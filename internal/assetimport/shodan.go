package assetimport

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func init() { register(shodan{}) }

// shodan host/search 接入,key 走查询参数(Shodan 官方口径)。
type shodan struct{}

func (shodan) Name() string { return "shodan" }

func (shodan) Search(ctx context.Context, base string, cred Credentials, query string, page, size int, hc *http.Client) (SearchResult, error) {
	if cred.APIKey == "" {
		return SearchResult{}, fmt.Errorf("shodan 需要 api key(设置页配置)")
	}
	if _, err := trimLimit(query, size, page); err != nil {
		return SearchResult{}, err
	}
	u := strings.TrimRight(base, "/") + "/shodan/host/search?" + url.Values{
		"key":   {cred.APIKey},
		"query": {query},
		"page":  {strconv.Itoa(page)},
	}.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return SearchResult{}, err
	}
	resp, err := clientOrDefault(hc).Do(req)
	if err != nil {
		return SearchResult{}, fmt.Errorf("shodan 请求失败: %w", wrapTransportErr(err))
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return SearchResult{}, fmt.Errorf("shodan 响应读取失败: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		// Shodan 错误响应形如 {"error": "..."}
		var e struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(body, &e) == nil && e.Error != "" {
			return SearchResult{}, fmt.Errorf("shodan: %s", e.Error)
		}
		return SearchResult{}, fmt.Errorf("shodan HTTP %d: %s", resp.StatusCode, truncateErrBody(body))
	}

	var out struct {
		Total   int64            `json:"total"`
		Matches []map[string]any `json:"matches"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return SearchResult{}, fmt.Errorf("shodan 响应解析失败: %w", err)
	}

	records := make([]EngineRecord, 0, len(out.Matches))
	for _, item := range out.Matches {
		r := shodanMatchToRecord(item)
		r.Engine = "shodan"
		normalizeRecord(&r)
		records = append(records, r)
	}
	return SearchResult{Total: out.Total, Records: records}, nil
}

func shodanMatchToRecord(m map[string]any) EngineRecord {
	s := func(src map[string]any, k string) string {
		if v, ok := src[k].(string); ok {
			return strings.TrimSpace(v)
		}
		return ""
	}
	num := func(src map[string]any, k string) int {
		if v, ok := src[k].(float64); ok {
			return int(v)
		}
		return 0
	}
	r := EngineRecord{
		IP:       s(m, "ip_str"),
		Port:     num(m, "port"),
		Protocol: s(m, "transport"),
		Org:      s(m, "org"),
		ASN:      s(m, "asn"),
		Banner:   s(m, "data"),
		OS:       s(m, "os"),
		LastSeen: s(m, "timestamp"),
		Extra:    map[string]any{},
	}
	if hs, ok := m["hostnames"].([]any); ok {
		for _, h := range hs {
			if hs1, ok := h.(string); ok && hs1 != "" {
				r.Domain = hs1
				break
			}
		}
	}
	if ds, ok := m["domains"].([]any); ok {
		for _, d := range ds {
			if ds1, ok := d.(string); ok && ds1 != "" {
				r.RootDomain = ds1
				break
			}
		}
	}
	if loc, ok := m["location"].(map[string]any); ok {
		r.Country = s(loc, "country_name")
		r.City = s(loc, "city")
	}
	if httpObj, ok := m["http"].(map[string]any); ok {
		r.Title = s(httpObj, "title")
		r.Server = s(httpObj, "server")
		r.StatusCode = num(httpObj, "status")
	}
	if prod := s(m, "product"); prod != "" {
		if ver := s(m, "version"); ver != "" {
			r.Technologies = append(r.Technologies, prod+" "+ver)
		} else {
			r.Technologies = append(r.Technologies, prod)
		}
	}
	if ssl, ok := m["ssl"].(map[string]any); ok {
		if cert, ok2 := ssl["cert"]; ok2 && cert != nil {
			if cb, err := json.Marshal(cert); err == nil {
				r.Extra["cert"] = string(cb)
			}
		}
	}
	if fav, ok := m["shodan-favicon"].(map[string]any); ok {
		if h := num(fav, "hash"); h != 0 {
			r.Favicon = strconv.Itoa(h)
		}
	}
	return r
}
