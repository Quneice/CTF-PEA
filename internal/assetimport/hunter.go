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

func init() { register(hunter{}) }

// hunter 奇安信鹰图 openApi/search 接入。search 参数是 base64 的
// {"web.search": query} JSON;web_api=1 返回结构化 arr。
type hunter struct{}

func (hunter) Name() string { return "hunter" }

func (hunter) Search(ctx context.Context, base string, cred Credentials, query string, page, size int, hc *http.Client) (SearchResult, error) {
	if cred.APIKey == "" || cred.Username == "" {
		return SearchResult{}, fmt.Errorf("hunter 需要 username 与 api-key(设置页配置)")
	}
	if _, err := trimLimit(query, size, page); err != nil {
		return SearchResult{}, err
	}
	searchB64 := base64.StdEncoding.EncodeToString([]byte(`{"web.search":"` + strings.ReplaceAll(query, `"`, `\"`) + `"}`))
	u := strings.TrimRight(base, "/") + "/openApi/search?" + url.Values{
		"username":  {cred.Username},
		"api-key":   {cred.APIKey},
		"search":    {searchB64},
		"page":      {strconv.Itoa(page)},
		"page_size": {strconv.Itoa(size)},
		"web_api":   {"1"},
	}.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return SearchResult{}, err
	}
	resp, err := clientOrDefault(hc).Do(req)
	if err != nil {
		return SearchResult{}, fmt.Errorf("hunter 请求失败: %w", wrapTransportErr(err))
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return SearchResult{}, fmt.Errorf("hunter 响应读取失败: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return SearchResult{}, fmt.Errorf("hunter HTTP %d: %s", resp.StatusCode, truncateErrBody(body))
	}

	var out struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			Total int              `json:"total"`
			Arr   []map[string]any `json:"arr"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return SearchResult{}, fmt.Errorf("hunter 响应解析失败: %w", err)
	}
	if out.Code != 200 {
		return SearchResult{}, fmt.Errorf("hunter: %s(code %d)", out.Message, out.Code)
	}

	records := make([]EngineRecord, 0, len(out.Data.Arr))
	for _, item := range out.Data.Arr {
		r := hunterItemToRecord(item)
		r.Engine = "hunter"
		normalizeRecord(&r)
		records = append(records, r)
	}
	return SearchResult{Total: int64(out.Data.Total), Records: records}, nil
}

func hunterItemToRecord(m map[string]any) EngineRecord {
	s := func(k string) string {
		if v, ok := m[k].(string); ok {
			return strings.TrimSpace(v)
		}
		return ""
	}
	num := func(k string) int {
		if v, ok := m[k].(float64); ok {
			return int(v)
		}
		return 0
	}
	r := EngineRecord{
		URL:        s("url"),
		IP:         s("ip"),
		Port:       num("port"),
		Protocol:   s("protocol"),
		Domain:     s("domain"),
		Title:      s("web_title"),
		StatusCode: num("status_code"),
		LastSeen:   s("updated_at"),
		FirstSeen:  s("created_at"),
		Extra:      map[string]any{},
	}
	// component: [{name, version}] → "Nginx 1.20"(空 version 只留名字)
	if comps, ok := m["component"].([]any); ok {
		for _, c := range comps {
			cm, ok := c.(map[string]any)
			if !ok {
				continue
			}
			name, _ := cm["name"].(string)
			ver, _ := cm["version"].(string)
			if name == "" {
				continue
			}
			if ver != "" {
				r.Technologies = append(r.Technologies, name+" "+ver)
			} else {
				r.Technologies = append(r.Technologies, name)
			}
		}
	}
	return r
}
