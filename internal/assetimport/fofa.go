package assetimport

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func init() { register(fOfa{}) }

// fOfa FOFA v1 search/all 接入。响应 results 是与 fields 参数同序的位置数组,
// 字段顺序由 fofaFields 锁定,新增字段只能追加在尾部。
// 不含 lastupdatetime:低等级账号查询该字段会返回 820001「没有权限搜索」。
// 文件导入(CSV/xlsx)仍可按表头映射 LastSeen(见 parse.go)。
type fOfa struct{}

func (fOfa) Name() string { return "fofa" }

const fofaFields = "host,ip,port,protocol,domain,link,title,server,icp,os,country_name,city,asn,org,banner,cert,favicon"

func (fOfa) Search(ctx context.Context, base string, cred Credentials, query string, page, size int, hc *http.Client) (SearchResult, error) {
	if cred.Email == "" || cred.Key == "" {
		return SearchResult{}, fmt.Errorf("fofa 需要 email 与 key(设置页配置)")
	}
	q, err := trimLimit(query, size, page)
	if err != nil {
		return SearchResult{}, err
	}
	u := strings.TrimRight(base, "/") + "/api/v1/search/all?" + url.Values{
		"email":   {cred.Email},
		"key":     {cred.Key},
		"qbase64": {base64.StdEncoding.EncodeToString([]byte(q))},
		"page":    {strconv.Itoa(page)},
		"size":    {strconv.Itoa(size)},
		"fields":  {fofaFields},
	}.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return SearchResult{}, err
	}
	resp, err := clientOrDefault(hc).Do(req)
	if err != nil {
		return SearchResult{}, fmt.Errorf("fofa 请求失败: %w", wrapTransportErr(err))
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return SearchResult{}, fmt.Errorf("fofa 响应读取失败: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return SearchResult{}, fmt.Errorf("fofa HTTP %d: %s", resp.StatusCode, truncateErrBody(body))
	}

	var out struct {
		Error   bool     `json:"error"`
		Errmsg  string   `json:"errmsg"`
		Size    int64    `json:"size"`
		Results [][]any  `json:"results"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return SearchResult{}, fmt.Errorf("fofa 响应解析失败: %w", err)
	}
	if out.Error {
		return SearchResult{}, fmt.Errorf("fofa: %s", out.Errmsg)
	}

	records := make([]EngineRecord, 0, len(out.Results))
	for _, row := range out.Results {
		r := fofaRowToRecord(row)
		r.Engine = "fofa"
		normalizeRecord(&r)
		records = append(records, r)
	}
	return SearchResult{Total: out.Size, Records: records}, nil
}

// fofaRowToRecord 按 fofaFields 的固定顺序做位置映射;越界/类型不符留零值。
func fofaRowToRecord(row []any) EngineRecord {
	get := func(i int) string {
		if i >= len(row) {
			return ""
		}
		switch v := row[i].(type) {
		case string:
			return strings.TrimSpace(v)
		case float64:
			return strconv.Itoa(int(v))
		default:
			return ""
		}
	}
	r := EngineRecord{
		IP:       get(1),
		Protocol: get(3),
		Domain:   get(4),
		Title:    get(6),
		Server:   get(7),
		ICP:      get(8),
		OS:       get(9),
		Country:  get(10),
		City:     get(11),
		ASN:      get(12),
		Org:      get(13),
		Banner:   get(14),
		Favicon:  get(16),
		Extra:    map[string]any{},
	}
	if p, err := strconv.Atoi(get(2)); err == nil {
		r.Port = p
	}
	r.URL = get(5)
	if r.URL == "" {
		r.URL = get(0) // host 列兜底(常为 host:port 形态)
	}
	if c := get(15); c != "" {
		r.Extra["cert"] = c
	}
	return r
}
