package assetimport

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/xuri/excelize/v2"
	"golang.org/x/text/encoding/simplifiedchinese"
)

// 解析层上限(2026-12-04 起:文件 100MB / 记录 10 万,与 server 端
// assetImportMaxParse / 预览 cap 同口径;曾为 20MB / 1000——只抬 server 层
// 漏掉本层会导致几千行的文件也被误报截断)。var 是为测试可调小验证截断与
// 超限语义,运行期不改。
var (
	maxParseBytes   = 100 << 20
	maxParseRecords = 100000
)

// DetectedFormat 描述一次解析的引擎与容器。
type DetectedFormat struct {
	Engine    string `json:"engine"`    // fofa|hunter|quake|shodan
	Container string `json:"container"` // csv|xlsx|json
}

// ParseFile 探测并解析平台导出文件;识别失败返回 error(调用方可让用户手选
// 引擎格式后走 ParseFileAs)。truncated=true 表示记录数超上限被裁剪(终审
// Important#6:静默截断会让用户误以为导入完整)。
func ParseFile(data []byte) ([]EngineRecord, DetectedFormat, bool, error) {
	if len(data) > maxParseBytes {
		return nil, DetectedFormat{}, false, fmt.Errorf("文件超过 %dMB 上限", maxParseBytes>>20)
	}
	container, err := sniffContainer(data)
	if err != nil {
		return nil, DetectedFormat{}, false, err
	}
	switch container {
	case "xlsx":
		engine, err := detectXlsxEngine(data)
		if err != nil {
			return nil, DetectedFormat{}, false, err
		}
		records, truncated, err := parseXlsxAs(data, engine)
		return records, DetectedFormat{Engine: engine, Container: "xlsx"}, truncated, err
	case "json":
		engine, err := detectJSONEngine(data)
		if err != nil {
			return nil, DetectedFormat{}, false, err
		}
		records, truncated, err := parseJSONAs(data, engine)
		return records, DetectedFormat{Engine: engine, Container: "json"}, truncated, err
	default: // csv
		records, engine, truncated, err := parseCSV(data)
		if err != nil {
			return nil, DetectedFormat{}, false, err
		}
		return records, DetectedFormat{Engine: engine, Container: "csv"}, truncated, nil
	}
}

// ParseFileAs 按用户手选格式解析(自动探测失败时的兜底)。CSV 的引擎由列头
// 决定,手选 engine 与列头识别结果不符时报错。
func ParseFileAs(data []byte, f DetectedFormat) ([]EngineRecord, bool, error) {
	if len(data) > maxParseBytes {
		return nil, false, fmt.Errorf("文件超过 %dMB 上限", maxParseBytes>>20)
	}
	switch f.Container {
	case "xlsx":
		return parseXlsxAs(data, f.Engine)
	case "json":
		return parseJSONAs(data, f.Engine)
	case "csv":
		records, engine, truncated, err := parseCSV(data)
		if err != nil {
			return nil, false, err
		}
		if f.Engine != "" && engine != f.Engine {
			return nil, false, fmt.Errorf("列头是 %s 格式,与手选 %s 不符", engine, f.Engine)
		}
		return records, truncated, nil
	default:
		return nil, false, fmt.Errorf("不支持的容器: %s", f.Container)
	}
}

// ---- 容器探测 ----

func sniffContainer(data []byte) (string, error) {
	if len(data) < 4 {
		return "", errors.New("文件内容过短")
	}
	if bytes.HasPrefix(data, []byte{0x50, 0x4B}) { // PK zip magic
		return "xlsx", nil
	}
	trimmed := bytes.TrimSpace(data)
	if bytes.HasPrefix(trimmed, []byte{0xEF, 0xBB, 0xBF}) { // BOM
		trimmed = trimmed[3:]
	}
	if len(trimmed) > 0 && (trimmed[0] == '[' || trimmed[0] == '{') {
		return "json", nil
	}
	return "csv", nil
}

// ---- 引擎列头识别 ----

type fieldSpec struct {
	engine string
	name   string // 归一化 EngineRecord 字段名
}

// engineHeaders 引擎 CSV/xlsx 列头 → EngineRecord 字段。Hunter 用中文列头
// (平台导出口径);其余用引擎字段名。同名表头可能属于多个引擎(ip/port/domain
// 等),值为 spec 列表;引擎归属由整表计分(bestEngine)判定。
var engineHeaders = map[string][]fieldSpec{
	"host": {{engine: "fofa", name: "URL"}},
	"link": {{engine: "fofa", name: "URL"}}, "url": {{engine: "hunter", name: "URL"}},
	"ip":   {{engine: "fofa", name: "IP"}, {engine: "hunter", name: "IP"}},
	"port": {{engine: "fofa", name: "Port"}, {engine: "hunter", name: "Port"}},
	"protocol": {{engine: "fofa", name: "Protocol"}, {engine: "hunter", name: "Protocol"}},
	"domain":   {{engine: "fofa", name: "Domain"}, {engine: "hunter", name: "Domain"}},
	"title":    {{engine: "fofa", name: "Title"}},
	"web_title": {{engine: "hunter", name: "Title"}},
	"server":   {{engine: "fofa", name: "Server"}},
	"icp":      {{engine: "fofa", name: "ICP"}},
	"os":       {{engine: "fofa", name: "OS"}},
	"country_name": {{engine: "fofa", name: "Country"}},
	"country":  {{engine: "shodan", name: "Country"}},
	"city":     {{engine: "fofa", name: "City"}},
	"asn":      {{engine: "fofa", name: "ASN"}},
	"org":      {{engine: "fofa", name: "Org"}},
	"banner":   {{engine: "fofa", name: "Banner"}},
	"data":     {{engine: "shodan", name: "Banner"}},
	"cert":     {{engine: "fofa", name: "Cert"}},
	"favicon":  {{engine: "fofa", name: "Favicon"}},
	"lastupdatetime": {{engine: "fofa", name: "LastSeen"}},
	"updated_at": {{engine: "hunter", name: "LastSeen"}},
	"status_code": {{engine: "hunter", name: "StatusCode"}},
	"component":   {{engine: "hunter", name: "Components"}},
	"product":     {{engine: "shodan", name: "Product"}},
	"version":     {{engine: "shodan", name: "ProductVersion"}},
	"transport":   {{engine: "shodan", name: "Protocol"}},
	"hostnames":   {{engine: "shodan", name: "Domain"}},
	"端口":     {{engine: "hunter", name: "Port"}},
	"协议":     {{engine: "hunter", name: "Protocol"}},
	"域名":     {{engine: "hunter", name: "Domain"}},
	"网站标题": {{engine: "hunter", name: "Title"}},
	"状态码":   {{engine: "hunter", name: "StatusCode"}},
	"组件":     {{engine: "hunter", name: "Components"}},
	"最近更新": {{engine: "hunter", name: "LastSeen"}},
}

func headerSpecs(header string) []fieldSpec {
	header = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(header, "\xef\xbb\xbf")))
	return engineHeaders[header]
}

// headerScore 按整表列头为每个引擎计分(命中列数)。
func headerScore(headers []string) map[string]int {
	score := map[string]int{}
	for _, h := range headers {
		for _, spec := range headerSpecs(h) {
			score[spec.engine]++
		}
	}
	return score
}

// rowSpecs 返回每列在指定引擎归属下的落位 spec。
func rowSpecs(headers []string, engine string) map[int]fieldSpec {
	out := map[int]fieldSpec{}
	for j, h := range headers {
		for _, spec := range headerSpecs(h) {
			if spec.engine == engine {
				out[j] = spec
				break
			}
		}
	}
	return out
}

func bestEngine(score map[string]int) (string, bool) {
	best, bestN := "", 0
	for engine, n := range score {
		if n > bestN {
			best, bestN = engine, n
		}
	}
	if bestN < 2 {
		return "", false
	}
	return best, true
}

// ---- xlsx ----

func detectXlsxEngine(data []byte) (string, error) {
	f, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		return "", fmt.Errorf("xlsx 读取失败: %w", err)
	}
	defer f.Close()
	sheet := f.GetSheetName(0)
	rows, err := f.GetRows(sheet)
	if err != nil || len(rows) == 0 {
		return "", errors.New("xlsx 首表为空")
	}
	engine, ok := bestEngine(headerScore(rows[0]))
	if !ok {
		return "", fmt.Errorf("无法从列头识别引擎格式(首行: %v),请手选引擎", rows[0])
	}
	return engine, nil
}

func parseXlsxAs(data []byte, engine string) ([]EngineRecord, bool, error) {
	f, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		return nil, false, fmt.Errorf("xlsx 读取失败: %w", err)
	}
	defer f.Close()
	rows, err := f.GetRows(f.GetSheetName(0))
	if err != nil || len(rows) < 2 {
		return nil, false, errors.New("xlsx 无数据行")
	}
	colSpec := rowSpecs(rows[0], engine)
	engineOf := engine
	if engineOf == "" {
		engineOf, _ = bestEngine(headerScore(rows[0]))
	}
	if engineOf == "" || len(colSpec) == 0 {
		return nil, false, errors.New("无法从列头识别引擎格式,请手选引擎")
	}
	records := make([]EngineRecord, 0, len(rows)-1)
	truncated := false
	for _, row := range rows[1:] {
		if len(records) >= maxParseRecords {
			truncated = true
			break
		}
		r := EngineRecord{Engine: engineOf, Extra: map[string]any{}}
		// 按列顺序应用,避免 map 迭代随机导致 host/link 谁覆盖 URL 不确定。
		for j := range rows[0] {
			spec, ok := colSpec[j]
			if !ok || j >= len(row) {
				continue
			}
			val := strings.TrimSpace(row[j])
			if val == "" {
				continue
			}
			applySpecToRecord(&r, spec.name, val)
		}
		normalizeRecord(&r)
		if r.IP != "" || r.Domain != "" || r.URL != "" {
			records = append(records, r)
		}
	}
	return records, truncated, nil
}

// ---- CSV(FOFA 导出为 GB18030 口径) ----

func decodeCSVBytes(data []byte) []byte {
	if utf8.Valid(data) {
		return data
	}
	if decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes(data); err == nil {
		return decoded
	}
	return data
}

func parseCSV(data []byte) ([]EngineRecord, string, bool, error) {
	trimmed := strings.TrimSpace(string(decodeCSVBytes(data)))
	if trimmed == "" {
		return nil, "", false, errors.New("CSV 为空")
	}
	// FOFA/Hunter 导出的 title 等字段可能带逗号、换行和转义引号。必须走
	// encoding/csv,不能按行/逗号直切,否则列会整体错位(导入大量失败)。
	r := csv.NewReader(strings.NewReader(trimmed))
	r.FieldsPerRecord = -1
	r.LazyQuotes = true
	r.TrimLeadingSpace = true
	headers, err := r.Read()
	if err == io.EOF {
		return nil, "", false, errors.New("CSV 为空")
	}
	if err != nil {
		return nil, "", false, fmt.Errorf("CSV 表头解析失败: %w", err)
	}
	engine, ok := bestEngine(headerScore(headers))
	if !ok {
		return nil, "", false, fmt.Errorf("无法从列头识别引擎格式(首行: %v),请手选引擎", headers)
	}
	colSpec := rowSpecs(headers, engine)
	records := make([]EngineRecord, 0, 1024)
	truncated := false
	for {
		row, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, "", false, fmt.Errorf("CSV 第 %d 行解析失败: %w", len(records)+2, err)
		}
		empty := true
		for _, v := range row {
			if strings.TrimSpace(v) != "" {
				empty = false
				break
			}
		}
		if empty {
			continue
		}
		if len(records) >= maxParseRecords {
			truncated = true
			break
		}
		rec := EngineRecord{Engine: engine, Extra: map[string]any{}}
		// 按表头顺序应用,保证 host/link 等重复语义列的优先级确定。
		for j := 0; j < len(headers); j++ {
			spec, ok := colSpec[j]
			if !ok || j >= len(row) {
				continue
			}
			val := strings.TrimSpace(row[j])
			if val == "" {
				continue
			}
			applySpecToRecord(&rec, spec.name, val)
		}
		normalizeRecord(&rec)
		if rec.IP != "" || rec.Domain != "" || rec.URL != "" {
			records = append(records, rec)
		}
	}
	return records, engine, truncated, nil
}

// ---- JSON(Quake 数组 / Shodan matches) ----

func detectJSONEngine(data []byte) (string, error) {
	var probe any
	if err := json.Unmarshal(data, &probe); err != nil {
		return "", fmt.Errorf("JSON 解析失败: %w", err)
	}
	var items []map[string]any
	switch v := probe.(type) {
	case []any:
		for _, it := range v {
			if m, ok := it.(map[string]any); ok {
				items = append(items, m)
			}
		}
	case map[string]any:
		if matches, ok := v["matches"].([]any); ok {
			for _, it := range matches {
				if m, ok := it.(map[string]any); ok {
					items = append(items, m)
				}
			}
		} else if arr, ok := v["data"].([]any); ok {
			for _, it := range arr {
				if m, ok := it.(map[string]any); ok {
					items = append(items, m)
				}
			}
		}
	}
	if len(items) == 0 {
		return "", errors.New("JSON 中未找到记录数组")
	}
	first := items[0]
	if _, ok := first["service"]; ok {
		return "quake", nil
	}
	if _, ok := first["matches"]; ok {
		return "shodan", nil
	}
	if _, ok := first["http"]; ok {
		return "shodan", nil
	}
	if _, ok := first["component"]; ok {
		return "hunter", nil
	}
	// service.name / location.country_cn 是 Quake 独有形态;matches[] 是 Shodan
	return "", errors.New("无法识别 JSON 引擎格式,请手选引擎")
}

func parseJSONAs(data []byte, engine string) ([]EngineRecord, bool, error) {
	if engine != "quake" && engine != "shodan" && engine != "hunter" {
		return nil, false, fmt.Errorf("JSON 容器只支持 quake/shodan/hunter,收到 %s", engine)
	}
	detected, err := detectJSONEngine(data)
	if err != nil {
		return nil, false, err
	}
	if detected != engine {
		return nil, false, fmt.Errorf("内容是 %s 格式,与手选 %s 不符", detected, engine)
	}
	// 走 adapter 的行映射:item→record 逻辑与在线查询共用
	var probe any
	_ = json.Unmarshal(data, &probe)
	var items []map[string]any
	truncated := false
	switch v := probe.(type) {
	case []any:
		for _, it := range v {
			if m, ok := it.(map[string]any); ok {
				items = append(items, m)
			}
		}
	case map[string]any:
		if matches, ok := v["matches"].([]any); ok {
			for _, it := range matches {
				if m, ok := it.(map[string]any); ok {
					items = append(items, m)
				}
			}
		} else if arr, ok := v["data"].([]any); ok {
			for _, it := range arr {
				if m, ok := it.(map[string]any); ok {
					items = append(items, m)
				}
			}
		}
	}
	records := make([]EngineRecord, 0, len(items))
	for _, item := range items {
		var r EngineRecord
		switch engine {
		case "quake":
			r = quakeItemToRecord(item)
		case "shodan":
			r = shodanMatchToRecord(item)
		case "hunter":
			r = hunterItemToRecord(item)
		}
		r.Engine = engine
		normalizeRecord(&r)
		if r.IP != "" || r.Domain != "" || r.URL != "" {
			records = append(records, r)
		}
		if len(records) >= maxParseRecords {
			truncated = true
			break
		}
	}
	return records, truncated, nil
}

// ---- 列头字段落位 ----

// applySpecToRecord 把一个列值落到 EngineRecord 对应字段(name 为字段语义名)。
func applySpecToRecord(r *EngineRecord, name, val string) {
	switch name {
	case "IP":
		r.IP = val
	case "Port":
		if p, err := strconv.Atoi(val); err == nil {
			r.Port = p
		}
	case "Protocol":
		r.Protocol = val
	case "Domain":
		r.Domain = val
	case "URL":
		v := strings.TrimSpace(val)
		if v == "" {
			break
		}
		// FOFA 同时有 host(host:port) 与 link(http://host)。优先保留带
		// scheme 的值;绝不把 URL 塞进 Domain(会把 http://... 当域名入库)。
		if r.URL == "" || (!strings.Contains(r.URL, "://") && strings.Contains(v, "://")) {
			r.URL = v
		}
	case "Title":
		r.Title = val
	case "Server":
		r.Server = val
	case "ICP":
		r.ICP = val
	case "OS":
		r.OS = val
	case "Country":
		r.Country = val
	case "City":
		r.City = val
	case "ASN":
		r.ASN = val
	case "Org":
		r.Org = val
	case "Banner":
		r.Banner = val
	case "Favicon":
		r.Favicon = val
	case "LastSeen":
		r.LastSeen = val
	case "StatusCode":
		if p, err := strconv.Atoi(val); err == nil {
			r.StatusCode = p
		}
	case "Components":
		// Hunter 组件列:"Nginx;1.20|Shiro" —— 分号连接 name/version,竖线分隔多个
		for _, part := range strings.Split(val, "|") {
			if part == "" {
				continue
			}
			kv := strings.SplitN(part, ";", 2)
			if len(kv) == 2 && kv[1] != "" {
				r.Technologies = append(r.Technologies, strings.TrimSpace(kv[0])+" "+strings.TrimSpace(kv[1]))
			} else {
				r.Technologies = append(r.Technologies, strings.TrimSpace(kv[0]))
			}
		}
	case "Product":
		if r.Technologies == nil || len(r.Technologies) == 0 {
			r.Technologies = append(r.Technologies, val)
		}
	case "ProductVersion":
		if len(r.Technologies) == 1 && !strings.Contains(r.Technologies[0], " ") {
			r.Technologies[0] = r.Technologies[0] + " " + val
		}
	case "Cert":
		r.Extra["cert"] = val
	}
}
