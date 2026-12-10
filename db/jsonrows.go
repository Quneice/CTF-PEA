package db

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"time"

	sqlite "modernc.org/sqlite"
)

// 本文件是 PostgreSQL→SQLite 迁移的运行时桥:
//   - insertJSONRows 等价 json_populate_record / json_populate_recordset
//     (按列名从 JSON 取值插入整行,归档恢复路径使用);
//   - json_array_clean 标量函数等价 ARRAY_REMOVE(ARRAY[...], NULL)
//     (去掉 NULL 元素后拼 JSON 数组,SQL 里生成"命中原因"一类列表)。
// 两者都只在 db 包内部使用,不改变上游 API 形状。

// jsonRowsExecer 插入辅助需要的最小接口(*sql.DB / *sql.Tx 都满足)。
type jsonRowsExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func init() {
	// 变参(-nArg=-1):跳过 NULL 元素,其余按 JSON 编码成数组文本。
	err := sqlite.RegisterScalarFunction("json_array_clean", -1,
		func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
			out := make([]any, 0, len(args))
			for _, a := range args {
				if a == nil {
					continue
				}
				out = append(out, a)
			}
			b, err := json.Marshal(out)
			if err != nil {
				return nil, err
			}
			return string(b), nil
		})
	if err != nil {
		panic(fmt.Sprintf("db: 注册 json_array_clean 失败: %v", err))
	}

	mustRegister := func(name string, nArg int32, fn func(*sqlite.FunctionContext, []driver.Value) (driver.Value, error)) {
		if err := sqlite.RegisterDeterministicScalarFunction(name, nArg, fn); err != nil {
			panic(fmt.Sprintf("db: 注册 %s 失败: %v", name, err))
		}
	}

	// json_merge_distinct(a, b):合并两个 JSON 数组,按元素的 JSON 文本去重
	// (等价 PG `ARRAY(SELECT DISTINCT unnest(x || y))`)。
	mustRegister("json_merge_distinct", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		return mergeJSONDistinct(argString(args[0]), argString(args[1]))
	})

	// json_merge_ports(a, b):合并开放端口对象数组(元素含 port/service 等键)。
	// 按 port 去重,service 为空的行让位给非空的,结果按端口号排序
	// (等价 PG assets upsert 里的 DISTINCT ON (port) ... ORDER BY port, service 空在后)。
	mustRegister("json_merge_ports", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		return mergeJSONPorts(argString(args[0]), argString(args[1]))
	})

	// json_merge_params(a, b):合并参数对象数组,按 (location, name) 去重,
	// 后者覆盖前者,按 location,name 排序(等价 PG endpoint params upsert)。
	mustRegister("json_merge_params", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		return mergeJSONParams(argString(args[0]), argString(args[1]))
	})

	// json_merge_objects(a, b):浅合并两个 JSON 对象,b 覆盖 a。
	// 一方 NULL/空/非法 JSON 时返回另一方文本;两方都坏时返回 '{}'。
	// upsert 的 extra 合并专用(替代曾用的 `||` 文本拼接——那会把
	// '{"a":1}' || '{}' 拼成非法 JSON)。
	mustRegister("json_merge_objects", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		return mergeJSONObjects(argString(args[0]), argString(args[1]))
	})

	// cidr_contains(net, ip):PG `net >>= inet` 网段包含判断的 SQLite 版。
	mustRegister("cidr_contains", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		n, err := netip.ParsePrefix(strings.TrimSpace(argString(args[0])))
		if err != nil {
			return false, nil // 脏数据视为不包含(上游 try_inet 语义)
		}
		ip, err := netip.ParseAddr(strings.TrimSpace(argString(args[1])))
		if err != nil {
			return false, nil
		}
		return n.Contains(ip.Unmap()), nil
	})

	// cidr_masklen(net):前缀长度(PG masklen)。
	mustRegister("cidr_masklen", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		n, err := netip.ParsePrefix(strings.TrimSpace(argString(args[0])))
		if err != nil {
			return nil, nil
		}
		return int64(n.Bits()), nil
	})

	// cidr_parseable(ip):IP 可解析(true/false;替代 PG try_inet(x) IS NULL 判断)。
	mustRegister("cidr_parseable", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		_, err := netip.ParseAddr(strings.TrimSpace(argString(args[0])))
		return err == nil, nil
	})

	// sqlite_epoch(t):把时间文本统一折算成 Unix 秒。
	// 现场同时存在两种写入格式:SQLite 原生 'YYYY-MM-DD HH:MM:SS[.SSS]'(now()/
	// CURRENT_TIMESTAMP/datetime())与 modernc 驱动写 time.Time 产生的 RFC3339
	// ('2026-...T...+08:00')。SQLite 内建 strftime/julianday 解析不了后者,
	// 时间比较必须经本函数折算后才可靠。
	mustRegister("sqlite_epoch", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		if len(args) == 0 || args[0] == nil {
			return nil, nil
		}
		// 驱动对 TIMESTAMP 声明列可能直接给出 time.Time(而非文本)。
		if t, ok := args[0].(time.Time); ok {
			return t.Unix(), nil
		}
		s := strings.TrimSpace(argString(args[0]))
		if s == "" {
			return nil, nil
		}
		if s == "now" {
			return time.Now().Unix(), nil
		}
		// 无差别尝试全部已知布局(注意:Go String() 形态含 "UTC" 字样,
		// 不能用 Contains(s,"T") 之类的启发式分流)。
		for _, layout := range []string{
			time.RFC3339Nano,
			time.RFC3339,
			"2006-01-02T15:04:05.999999999",
			"2006-01-02 15:04:05.999999999",
			"2006-01-02 15:04:05.999999999 -0700 MST", // Go time.Time.String() 形态
			"2006-01-02 15:04:05.999999999 Z0700 MST",
			"2006-01-02",
		} {
			if t, err := time.Parse(layout, s); err == nil {
				return t.Unix(), nil
			}
		}
		return nil, nil // 不可解析 → NULL,比较结果为假(调用方按语义兜底)
	})

	// sqlite_iso(t):统一折算成 UTC RFC3339 文本(JSON 里 time.Time 反序列化
	// 的标准形态;替代归档聚合里裸的 max(ts) 文本)。
	mustRegister("sqlite_iso", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		if t, ok := args[0].(time.Time); ok {
			return t.UTC().Format(time.RFC3339), nil
		}
		s := strings.TrimSpace(argString(args[0]))
		if s == "" {
			return nil, nil
		}
		if s == "now" {
			return time.Now().UTC().Format(time.RFC3339), nil
		}
		for _, layout := range []string{
			time.RFC3339Nano,
			time.RFC3339,
			"2006-01-02T15:04:05.999999999",
			"2006-01-02 15:04:05.999999999",
			"2006-01-02 15:04:05.999999999 -0700 MST",
			"2006-01-02 15:04:05.999999999 Z0700 MST",
			"2006-01-02",
		} {
			if t, err := time.Parse(layout, s); err == nil {
				return t.UTC().Format(time.RFC3339), nil
			}
		}
		return nil, nil
	})

	// sqlite_day(t):折算成 UTC 'YYYY-MM-DD'(PG to_char(ts AT TIME ZONE 'UTC',
	// 'YYYY-MM-DD') 的替代;按天分组的键)。
	mustRegister("sqlite_day", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		if t, ok := args[0].(time.Time); ok {
			return t.UTC().Format("2006-01-02"), nil
		}
		s := strings.TrimSpace(argString(args[0]))
		if s == "" {
			return nil, nil
		}
		for _, layout := range []string{
			time.RFC3339Nano,
			time.RFC3339,
			"2006-01-02T15:04:05.999999999",
			"2006-01-02 15:04:05.999999999",
			"2006-01-02 15:04:05.999999999 -0700 MST", // Go time.Time.String() 形态
			"2006-01-02 15:04:05.999999999 Z0700 MST",
			"2006-01-02",
		} {
			if t, err := time.Parse(layout, s); err == nil {
				return t.UTC().Format("2006-01-02"), nil
			}
		}
		return nil, nil
	})
}

func argString(v driver.Value) string {
	switch t := v.(type) {
	case string:
		return t
	case []byte:
		return string(t)
	default:
		return ""
	}
}

// jsonElements 把 JSON 文本解析成元素切片(对象/数组均接受;空/非法→空)。
func jsonElements(s string) ([]any, error) {
	s = strings.TrimSpace(s)
	if s == "" || s == "null" {
		return nil, nil
	}
	if strings.HasPrefix(s, "[") {
		var arr []any
		if err := json.Unmarshal([]byte(s), &arr); err != nil {
			return nil, err
		}
		return arr, nil
	}
	var single any
	if err := json.Unmarshal([]byte(s), &single); err != nil {
		return nil, err
	}
	return []any{single}, nil
}

func canonicalJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprint(v)
	}
	return string(b)
}

func mergeJSONDistinct(a, b string) (driver.Value, error) {
	ea, err := jsonElements(a)
	if err != nil {
		return nil, err
	}
	eb, err := jsonElements(b)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	out := make([]any, 0, len(ea)+len(eb))
	for _, e := range append(append([]any{}, ea...), eb...) {
		k := canonicalJSON(e)
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, e)
	}
	return marshalCompact(out)
}

func mergeJSONPorts(a, b string) (driver.Value, error) {
	ea, err := jsonElements(a)
	if err != nil {
		return nil, err
	}
	eb, err := jsonElements(b)
	if err != nil {
		return nil, err
	}
	type entry struct {
		elem  map[string]any
		port  int64
		svcOK bool
	}
	out := []*entry{}
	idx := map[string]int{}
	for _, e := range append(append([]any{}, ea...), eb...) {
		m, ok := e.(map[string]any)
		if !ok {
			continue
		}
		portKey := fmt.Sprint(m["port"])
		svc := fmt.Sprint(m["service"])
		if i, dup := idx[portKey]; dup {
			if !out[i].svcOK && svc != "" && svc != "<nil>" {
				out[i] = &entry{elem: m, svcOK: true} // 非空 service 顶替空行
			}
			continue
		}
		p, _ := strconv.ParseInt(portKey, 10, 64)
		idx[portKey] = len(out)
		out = append(out, &entry{elem: m, port: p, svcOK: svc != "" && svc != "<nil>"})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].port < out[j].port })
	arr := make([]any, 0, len(out))
	for _, e := range out {
		arr = append(arr, e.elem)
	}
	return marshalCompact(arr)
}

func mergeJSONParams(a, b string) (driver.Value, error) {
	ea, err := jsonElements(a)
	if err != nil {
		return nil, err
	}
	eb, err := jsonElements(b)
	if err != nil {
		return nil, err
	}
	type entry struct {
		elem map[string]any
		loc  string
		name string
	}
	out := []*entry{}
	idx := map[string]int{}
	for _, e := range append(append([]any{}, ea...), eb...) {
		m, ok := e.(map[string]any)
		if !ok {
			continue
		}
		loc := fmt.Sprint(m["location"])
		name := fmt.Sprint(m["name"])
		key := loc + "\x00" + name
		if i, dup := idx[key]; dup {
			out[i] = &entry{elem: m, loc: loc, name: name} // 后者覆盖
			continue
		}
		idx[key] = len(out)
		out = append(out, &entry{elem: m, loc: loc, name: name})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].loc != out[j].loc {
			return out[i].loc < out[j].loc
		}
		return out[i].name < out[j].name
	})
	arr := make([]any, 0, len(out))
	for _, e := range out {
		arr = append(arr, e.elem)
	}
	return marshalCompact(arr)
}

// mergeJSONObjects 浅合并两个 JSON 对象文本,b 覆盖 a。一方 NULL/空/非法时
// 原样返回另一方;两方都坏返回 '{}'。非对象 JSON(数组/标量)按非法处理——
// extra 列的契约是对象。
func mergeJSONObjects(a, b string) (driver.Value, error) {
	parse := func(s string) map[string]any {
		s = strings.TrimSpace(s)
		if s == "" {
			return nil
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(s), &m); err != nil {
			return nil
		}
		return m
	}
	ma, mb := parse(a), parse(b)
	switch {
	case ma == nil && mb == nil:
		return "{}", nil
	case ma == nil:
		return marshalCompact(mb)
	case mb == nil:
		return marshalCompact(ma)
	}
	for k, v := range mb {
		ma[k] = v
	}
	return marshalCompact(ma)
}

func marshalCompact(v any) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return "", err
	}
	return strings.TrimRight(buf.String(), "\n"), nil
}

// insertJSONRows 把 JSON(单个对象或对象数组)按列名映射插入 table。
// 等价于上游 `INSERT INTO t SELECT * FROM json_populate_recordset(NULL::t, ?)`。
// 列清单取自 PRAGMA table_info,冲突策略由 conflictClause 控制(如
// " ON CONFLICT DO NOTHING")。返回受影响行数。
func insertJSONRows(ctx context.Context, e jsonRowsExecer, table, data, conflictClause string) (int64, error) {
	cols, defaults, err := tableColumnsWithDefaults(ctx, e, table)
	if err != nil {
		return 0, err
	}
	if len(cols) == 0 {
		return 0, fmt.Errorf("insertJSONRows: 表 %s 无列", table)
	}
	// data 可能是对象或数组,统一包成数组。
	trimmed := strings.TrimSpace(data)
	if strings.HasPrefix(trimmed, "{") {
		trimmed = "[" + trimmed + "]"
	}
	extracts := make([]string, len(cols))
	for i, c := range cols {
		expr := "json_extract(j.value,'$." + jsonKeyQuote(c) + "')"
		if defaults[c] != "" {
			// 归档行缺键 → 回退到建表默认值(否则 NOT NULL 列直接违约)。
			expr = "COALESCE(" + expr + ", " + defaults[c] + ")"
		}
		extracts[i] = expr
	}
	// SELECT 源的 upsert 存在解析歧义:冲突子句前必须有 WHERE true。
	if conflictClause != "" && !strings.Contains(conflictClause, "WHERE") {
		conflictClause = " WHERE true" + conflictClause
	}
	q := fmt.Sprintf("INSERT INTO %s(%s) SELECT %s FROM json_each(?1) j%s",
		table, strings.Join(cols, ","), strings.Join(extracts, ","), conflictClause)
	res, err := e.ExecContext(ctx, q, trimmed)
	if err != nil {
		return 0, fmt.Errorf("insertJSONRows(%s): %w", table, err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// tableColumns 返回表的列名(按定义顺序)。
func tableColumns(ctx context.Context, e jsonRowsExecer, table string) ([]string, error) {
	cols, _, err := tableColumnsWithDefaults(ctx, e, table)
	return cols, err
}

// tableColumnsWithDefaults 返回列名与各列默认值文本(无默认→空串)。
func tableColumnsWithDefaults(ctx context.Context, e jsonRowsExecer, table string) ([]string, map[string]string, error) {
	rows, err := e.QueryContext(ctx, "SELECT name, COALESCE(dflt_value,'') FROM pragma_table_info(?)", table)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var cols []string
	defaults := map[string]string{}
	for rows.Next() {
		var name, dflt string
		if err := rows.Scan(&name, &dflt); err != nil {
			return nil, nil, err
		}
		cols = append(cols, name)
		defaults[name] = dflt
	}
	return cols, defaults, rows.Err()
}

// jsonKeyQuote 为 JSON 路径键转义双引号(列名不含引号,防御性处理)。
func jsonKeyQuote(k string) string {
	return strings.ReplaceAll(k, `"`, `\"`)
}

// jsonIDs 把 []int64 编码成 JSON 数组文本。pgx 时代驱动会把切片绑定成 PG
// 数组(ANY($1) 直接可用);modernc/sqlite 需要文本,配合
// `IN (SELECT CAST(value AS INTEGER) FROM json_each(?N))` 使用。
func jsonIDs(ids []int64) string {
	b, _ := json.Marshal(ids)
	return string(b)
}

// jsonArg 任意 Go 值 → JSON 文本(切片绑定的通用形态)。
func jsonArg(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}
