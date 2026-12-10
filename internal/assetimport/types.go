// Package assetimport 网络空间搜索引擎(FOFA/Hunter/Quake/Shodan)的数据接入层:
// 平台 adapter、响应归一化(EngineRecord)、引擎记录→资产展开、平台导出文件解析。
// 本包不落库——server 层拿到归一化/展开结果后走 db 资产 upsert 管线。
package assetimport

import (
	"context"
	"net/http"
	"sync"
	"time"
)

// EngineRecord 是四平台响应的统一归一化形态(JSON tag 供前端预览直接消费)。
// 平台私有字段(cert/jarm/组件原始结构等)进 Extra。
type EngineRecord struct {
	Engine       string         `json:"engine"`
	IP           string         `json:"ip,omitempty"`
	Port         int            `json:"port,omitempty"`
	Protocol     string         `json:"protocol,omitempty"`
	Domain       string         `json:"domain,omitempty"`        // 子域/主机名
	RootDomain   string         `json:"root_domain,omitempty"`   // 平台直接给出时填,展开时兜底派生
	URL          string         `json:"url,omitempty"`
	Title        string         `json:"title,omitempty"`
	Server       string         `json:"server,omitempty"`        // HTTP Server 头
	Banner       string         `json:"banner,omitempty"`        // 服务 Banner(截断 2KB)
	OS           string         `json:"os,omitempty"`
	Country      string         `json:"country,omitempty"`
	City         string         `json:"city,omitempty"`
	ASN          string         `json:"asn,omitempty"`
	Org          string         `json:"org,omitempty"`           // ASN 组织/运营商
	ICP          string         `json:"icp,omitempty"`
	Technologies []string       `json:"technologies,omitempty"`  // 组件/产品指纹
	Favicon      string         `json:"favicon,omitempty"`       // favicon hash(mmh3 口径)
	StatusCode   int            `json:"status_code,omitempty"`
	Extra        map[string]any `json:"extra,omitempty"`         // cert/jarm/first_seen/protocol/原始字段
	FirstSeen    string         `json:"first_seen,omitempty"`
	LastSeen     string         `json:"last_seen,omitempty"`
	Preexisting  bool           `json:"preexisting,omitempty"`   // 预览标记:库内已存在(不落库,server 填充)
}

// Credentials 是平台鉴权配置;各 adapter 按需取用,零值字段不进请求。
// 字段只在本进程内存与本地 settings 表之间流转,不得写日志/回显。
type Credentials struct {
	Email    string // FOFA
	Key      string // FOFA
	Username string // Hunter
	APIKey   string // Hunter / Shodan
	Token    string // Quake
}

// SearchResult 是一次引擎查询的归一化结果。
type SearchResult struct {
	Total   int64          `json:"total"`
	Records []EngineRecord `json:"records"`
}

// Adapter 是平台接入的统一接口。base 为平台根地址(生产为官方域名,测试注入
// httptest 地址);hc 为出网 client(server 层按请求传代理/超时 client,nil=包默认
// 15s client)——不走包级全局换入,避免并发请求互相串台(终审 Important#3)。
// 实现必须:错误信息含平台原文但不含凭据、字段映射以 testdata 真实响应样本为准。
type Adapter interface {
	Name() string
	Search(ctx context.Context, base string, cred Credentials, query string, page, size int, hc *http.Client) (SearchResult, error)
}

var (
	registryMu sync.RWMutex
	registry   = map[string]Adapter{}
	httpClient = &http.Client{Timeout: 15 * time.Second}
)

func register(a Adapter) {
	registryMu.Lock()
	defer registryMu.Unlock()
	registry[a.Name()] = a
}

// Get returns the adapter registered under name.
func Get(name string) (Adapter, bool) {
	registryMu.RLock()
	defer registryMu.RUnlock()
	a, ok := registry[name]
	return a, ok
}

// Names returns the registered engine names (unsorted, stable content).
func Names() []string {
	registryMu.RLock()
	defer registryMu.RUnlock()
	out := make([]string, 0, len(registry))
	for k := range registry {
		out = append(out, k)
	}
	return out
}

// SetHTTPClient injects the outbound client (proxy/egress transport wiring
// belongs to the server layer). Passing nil restores the default.
func SetHTTPClient(c *http.Client) {
	registryMu.Lock()
	defer registryMu.Unlock()
	if c == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
		return
	}
	httpClient = c
}

// HTTPClient returns the current outbound client(server 层组合代理时读取/恢复)。
func HTTPClient() *http.Client {
	registryMu.RLock()
	defer registryMu.RUnlock()
	return httpClient
}

func clientOrDefault(hc *http.Client) *http.Client {
	if hc != nil {
		return hc
	}
	registryMu.RLock()
	defer registryMu.RUnlock()
	return httpClient
}

// Empty 报告凭据是否完全未配置(连通性测试的前置校验)。
func (c Credentials) Empty() bool {
	return c.Email == "" && c.Key == "" && c.Username == "" && c.APIKey == "" && c.Token == ""
}
