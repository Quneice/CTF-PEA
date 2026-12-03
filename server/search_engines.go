package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/assetimport"
)

// =====================================================================
// 网络空间搜索引擎凭据与连通性测试(设计 §10)
// 凭据只存本地 settings 表;GET 响应脱敏(末 4 位),任何错误信息不回显 key。
// =====================================================================

// searchEngineSettingKeys 平台 → 设置键(平铺,仿 web-search 先例)。
// secret 字段值脱敏返回;public 字段明文返回。
type engineField struct {
	key    string // settings 键
	secret bool
}

var searchEngineFields = map[string][]engineField{
	"fofa": {
		{key: "search_engine.fofa.email", secret: false},
		{key: "search_engine.fofa.key", secret: true},
	},
	"hunter": {
		{key: "search_engine.hunter.username", secret: false},
		{key: "search_engine.hunter.api_key", secret: true},
	},
	"quake": {
		{key: "search_engine.quake.token", secret: true},
	},
	"shodan": {
		{key: "search_engine.shodan.api_key", secret: true},
	},
}

// jsonName 把 settings 键映射到前端字段名(search_engine.<engine>.<field>)。
func jsonName(engine, key string) string {
	return strings.TrimPrefix(key, "search_engine."+engine+".")
}

var searchEngineDefaultBases = map[string]string{
	"fofa":   "https://fofa.info",
	"hunter": "https://hunter.qianxin.com",
	"quake":  "https://quake.360.net",
	"shodan": "https://api.shodan.io",
}

func maskSecret(v string) string {
	if v == "" {
		return ""
	}
	if len(v) <= 4 {
		return "****"
	}
	return "****" + v[len(v)-4:]
}

// engineCredentials 从 settings 收集某平台的凭据。
func engineCredentials(pg *db.DB, engine string) (assetimport.Credentials, error) {
	var cred assetimport.Credentials
	for _, f := range searchEngineFields[engine] {
		v, _, err := pg.GetSetting(f.key)
		if err != nil {
			return cred, err
		}
		switch jsonName(engine, f.key) {
		case "email":
			cred.Email = v
		case "key":
			cred.Key = v
		case "username":
			cred.Username = v
		case "api_key":
			cred.APIKey = v
		case "token":
			cred.Token = v
		}
	}
	return cred, nil
}

func (s *Server) engineBase(engine string) string {
	if s.searchEngineBases != nil {
		if b, ok := s.searchEngineBases[engine]; ok {
			return b
		}
	}
	return searchEngineDefaultBases[engine]
}

// engineClient 构建出网 client;请求体可选 proxy 字段(与 testWebSearch 同口径,
// 空=直连)。
func engineClient(proxy string) (*http.Client, error) {
	proxy = strings.TrimSpace(proxy)
	if proxy == "" {
		return assetimport.HTTPClient(), nil
	}
	pu, err := url.Parse(proxy)
	if err != nil || pu.Scheme == "" {
		return nil, fmt.Errorf("代理地址无效: %q", proxy)
	}
	return &http.Client{
		Timeout:   15 * time.Second,
		Transport: &http.Transport{Proxy: http.ProxyURL(pu)},
	}, nil
}

// GET /api/settings/search-engines
func (s *Server) getSearchEngines(w http.ResponseWriter, r *http.Request) {
	pg := s.m.pg
	if pg == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	out := map[string]map[string]any{}
	for engine, fields := range searchEngineFields {
		entry := map[string]any{}
		configured := false
		for _, f := range fields {
			v, _, err := pg.GetSetting(f.key)
			if err != nil {
				writeErr(w, 500, err.Error())
				return
			}
			name := jsonName(engine, f.key)
			if f.secret {
				entry[name+"_masked"] = maskSecret(v)
				if v != "" {
					configured = true
				}
			} else {
				entry[name] = v
			}
		}
		entry["configured"] = configured
		out[engine] = entry
	}
	writeJSON(w, 200, out)
}

// PUT /api/settings/search-engines
// body: {"fofa":{"email":"…","key":"…"|null}} — 字段省略/null 保留原值,
// 显式 "" 清除;secret 字段只在显式提供新值时覆盖。
func (s *Server) putSearchEngines(w http.ResponseWriter, r *http.Request) {
	pg := s.m.pg
	if pg == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	var body map[string]map[string]any
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&body); err != nil {
		writeErr(w, 400, "invalid JSON: "+err.Error())
		return
	}
	values := map[string]string{}
	for engine, fields := range searchEngineFields {
		provided, ok := body[engine]
		if !ok {
			continue
		}
		for _, f := range fields {
			raw, present := provided[jsonName(engine, f.key)]
			if !present || raw == nil {
				continue // 省略/null = 保留
			}
			str, ok := raw.(string)
			if !ok {
				writeErr(w, 400, fmt.Sprintf("%s.%s 必须是字符串", engine, jsonName(engine, f.key)))
				return
			}
			values[f.key] = str
		}
	}
	if len(values) > 0 {
		if err := pg.SetSettingsAtomic(r.Context(), values); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// POST /api/settings/search-engines/{engine}/test — 无害小查询(1 条)探测连通性。
func (s *Server) testSearchEngine(w http.ResponseWriter, r *http.Request) {
	pg := s.m.pg
	if pg == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	engine := r.PathValue("engine")
	if _, ok := searchEngineFields[engine]; !ok {
		writeErr(w, 404, "未知引擎: "+engine)
		return
	}
	fail := func(format string, args ...any) {
		writeJSON(w, 200, map[string]any{"ok": false, "error": fmt.Sprintf(format, args...)})
	}
	cred, err := engineCredentials(pg, engine)
	if err != nil {
		fail("读取凭据失败: %v", err)
		return
	}
	if cred.Empty() {
		fail("%s 尚未配置凭据(设置页填写后重试)", engine)
		return
	}
	var body struct {
		Query string `json:"query"`
		Proxy string `json:"proxy"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil && !isEOF(err) {
		fail("请求解析失败: %v", err)
		return
	}
	query := strings.TrimSpace(body.Query)
	if query == "" {
		target := "example.com"
		query, _ = assetimport.SimpleQuery(engine, target)
	}
	client, err := engineClient(body.Proxy)
	if err != nil {
		fail("%v", err)
		return
	}
	prev := assetimport.HTTPClient()
	assetimport.SetHTTPClient(client)
	defer assetimport.SetHTTPClient(prev)

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	adapter, _ := assetimport.Get(engine)
	res, err := adapter.Search(ctx, s.engineBase(engine), cred, query, 1, 1)
	if err != nil {
		fail("%v", err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "total": res.Total})
}

func isEOF(err error) bool {
	return err != nil && strings.Contains(err.Error(), "EOF")
}
