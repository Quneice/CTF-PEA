package assetimport

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
)

func init() { register(quake{}) }

// quake 360 Quake v3 search/quake_service 接入,鉴权走 X-QuakeToken 头。
type quake struct{}

func (quake) Name() string { return "quake" }

func (quake) Search(ctx context.Context, base string, cred Credentials, query string, page, size int, hc *http.Client) (SearchResult, error) {
	if cred.Token == "" {
		return SearchResult{}, fmt.Errorf("quake 需要 token(设置页配置)")
	}
	if _, err := trimLimit(query, size, page); err != nil {
		return SearchResult{}, err
	}
	payload, _ := json.Marshal(map[string]any{
		"query": query,
		"start": (page - 1) * size,
		"limit": size,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		strings.TrimRight(base, "/")+"/api/v3/search/quake_service", bytes.NewReader(payload))
	if err != nil {
		return SearchResult{}, err
	}
	req.Header.Set("X-QuakeToken", cred.Token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := clientOrDefault(hc).Do(req)
	if err != nil {
		return SearchResult{}, fmt.Errorf("quake 请求失败: %w", wrapTransportErr(err))
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return SearchResult{}, fmt.Errorf("quake 响应读取失败: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return SearchResult{}, fmt.Errorf("quake HTTP %d: %s", resp.StatusCode, truncateErrBody(body))
	}

	var out struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Meta    struct {
			Total int64 `json:"total"`
		} `json:"meta"`
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return SearchResult{}, fmt.Errorf("quake 响应解析失败: %w", err)
	}
	if out.Code != 0 {
		return SearchResult{}, fmt.Errorf("quake: %s(code %d)", out.Message, out.Code)
	}

	records := make([]EngineRecord, 0, len(out.Data))
	for _, item := range out.Data {
		r := quakeItemToRecord(item)
		r.Engine = "quake"
		normalizeRecord(&r)
		records = append(records, r)
	}
	return SearchResult{Total: out.Meta.Total, Records: records}, nil
}

func quakeItemToRecord(m map[string]any) EngineRecord {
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
		IP:       s(m, "ip"),
		Port:     num(m, "port"),
		Domain:   s(m, "hostname"),
		Protocol: s(m, "transport"),
		Org:      s(m, "org"),
		LastSeen: s(m, "timestamp"),
		Extra:    map[string]any{},
	}
	if asn, ok := m["asn"].(float64); ok && asn > 0 {
		r.ASN = "AS" + strconv.Itoa(int(asn))
	}
	if loc, ok := m["location"].(map[string]any); ok {
		r.Country = s(loc, "country_cn")
		r.City = s(loc, "city_cn")
	}
	svc, _ := m["service"].(map[string]any)
	if svc != nil {
		name := s(svc, "name")
		if name != "" {
			r.Protocol = name // service.name 是服务语义(如 http),优先于 transport
		}
		r.OS = s(svc, "os")
		r.Banner = s(svc, "banner")
		if httpObj, ok := svc["http"].(map[string]any); ok {
			r.Title = s(httpObj, "title")
			r.Server = s(httpObj, "server")
			r.StatusCode = num(httpObj, "status_code")
			if r.URL == "" {
				r.URL = s(httpObj, "host")
			}
		}
		// cert 可能是对象/字符串,统一序列化进 extra
		if c, ok := svc["cert"]; ok && c != nil {
			if cs, ok := c.(string); ok {
				r.Extra["cert"] = cs
			} else if cb, err := json.Marshal(c); err == nil {
				r.Extra["cert"] = string(cb)
			}
		}
	}
	if fav, ok := m["favicon"].(map[string]any); ok {
		r.Favicon = s(fav, "hash")
	}
	return r
}
