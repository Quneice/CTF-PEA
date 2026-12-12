package assetimport

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"

	"github.com/Quneice/CTF-PEA/db"
)

// AssetWrite 是一条引擎记录展开出的单个资产写入请求(Kind 指明生效成员)。
// server 层逐条走 db 资产 upsert 管线,归属(ICP/域名/IP)由管线自身完成。
type AssetWrite struct {
	Kind       string // root_domain | subdomain | http | other | ip
	RootDomain db.UpsertRootDomainReq
	Subdomain  db.UpsertSubdomainReq
	HTTP       db.UpsertHTTPServiceReq
	Other      db.UpsertOtherServiceReq
	IPReq      db.UpsertIPReq
}

// ExpandRecord 把一条归一化引擎记录展开为 1..N 条资产写入(设计 §9 裁决):
//   - domain 非空 → 顶点域落 root_domain 行、真子域落 subdomain 行(有 IP 时
//     record_type='A' + record_value=[ip],避免空 record_type 与侦察写入拆成两行);
//   - http/https → http 服务行(os/banner/extra 落此行,Server 头进 extra.server);
//   - 其余有端口的 → other 服务行(service_name=protocol,空则 "tcp");
//   - geo/asn/org 只落 ip 行(无 IP 时随域名行,不凭空造 ip);
//   - 每行都带批次/来源溯源;companyID 非空时显式落进全部写入(导入指定公司)。
func ExpandRecord(r EngineRecord, taskID int64, batchKey, sourceType string, sourceDetail map[string]any, companyID *int64) []AssetWrite {
	ipStr := r.IP
	if ipStr != "" && net.ParseIP(ipStr) == nil {
		ipStr = "" // 脏 IP 丢弃,geo 随域名行走
	}
	rootDomain := r.RootDomain
	if rootDomain == "" && r.Domain != "" && net.ParseIP(r.Domain) == nil {
		rd, _ := db.RootDomain(strings.ToLower(r.Domain))
		if rd != "" {
			rootDomain = rd
		}
	}
	domain := strings.ToLower(strings.TrimSpace(r.Domain))
	if domain != "" && net.ParseIP(domain) != nil {
		domain = "" // hostname 位置放的是 IP,不当作子域
	}
	isHTTP := r.Protocol == "http" || r.Protocol == "https"
	// Shodan 等平台的 protocol 字段是 transport(tcp),但记录携带 HTTP 探测数据
	// (状态码/标题/Server 头)——按探测事实识别为 HTTP(终审 Important#7),
	// 端口 443 假定 https,其余假定为 http。
	if !isHTTP && (r.StatusCode > 0 || (r.Server != "" && r.URL != "") || (r.Title != "" && r.URL != "")) {
		isHTTP = true
		if r.Protocol == "" || r.Protocol == "tcp" || r.Protocol == "udp" {
			if r.Port == 443 {
				r.Protocol = "https"
			} else {
				r.Protocol = "http"
			}
		}
	}

	var ws []AssetWrite

	// 域名行:apex → root_domain,子域 → subdomain
	if rootDomain != "" {
		ws = append(ws, AssetWrite{Kind: "root_domain", RootDomain: db.UpsertRootDomainReq{
			Domain: rootDomain, ICP: r.ICP, TaskID: taskID, CompanyID: companyID,
			SourceType: sourceType, SourceDetail: sourceDetail, BatchKey: batchKey,
		}})
	}
	if domain != "" && domain != rootDomain {
		sub := db.UpsertSubdomainReq{
			Domain: domain, TaskID: taskID, CompanyID: companyID,
			SourceType: sourceType, SourceDetail: sourceDetail, BatchKey: batchKey,
			ICP: r.ICP,
		}
		// geo 在无 IP 时随域名行;有 IP 时走 ip 行(见下),但子域行本身也带 IP
		// (record_type='A' 的 record_value),管线会自动建/绑定 ip 资产。
		if ipStr == "" {
			sub.Country, sub.City, sub.ASN, sub.Org = r.Country, r.City, r.ASN, r.Org
		} else {
			sub.RecordType = "A"
			sub.RecordValue = []string{ipStr}
		}
		ws = append(ws, AssetWrite{Kind: "subdomain", Subdomain: sub})
	}

	// 服务行
	svcExtra := map[string]any{}
	for k, v := range r.Extra {
		svcExtra[k] = v
	}
	if r.Server != "" {
		svcExtra["server"] = r.Server
	}
	if r.Protocol != "" {
		svcExtra["protocol"] = r.Protocol
	}
	if r.Favicon != "" {
		svcExtra["favicon"] = r.Favicon
	}
	if r.FirstSeen != "" {
		svcExtra["first_seen"] = r.FirstSeen
	}

	if isHTTP {
		urlStr := ensureHTTPURL(r.URL, r.Protocol)
		if urlStr == "" {
			urlStr = serviceURL(r.Protocol, domain, ipStr, r.Port)
		}
		if urlStr != "" {
			ws = append(ws, AssetWrite{Kind: "http", HTTP: db.UpsertHTTPServiceReq{
				URL: urlStr, Technologies: r.Technologies,
				StatusCode: intPtr(r.StatusCode), PageTitle: r.Title,
				IP: ipStr, TaskID: taskID, CompanyID: companyID,
				OS: r.OS, Banner: r.Banner,
				Extra: svcExtra,
				SourceType: sourceType, SourceDetail: sourceDetail, BatchKey: batchKey,
			}})
		}
	} else if r.Port > 0 && (domain != "" || ipStr != "") {
		name := r.Protocol
		if name == "" {
			name = "tcp"
		}
		ws = append(ws, AssetWrite{Kind: "other", Other: db.UpsertOtherServiceReq{
			Domain: domain, IP: ipStr, Port: r.Port, ServiceName: name,
			TaskID: taskID, CompanyID: companyID,
			OS: r.OS, Banner: r.Banner, Extra: svcExtra,
			SourceType: sourceType, SourceDetail: sourceDetail, BatchKey: batchKey,
		}})
	}

	// ip 行承载 geo/asn/org(geo 的唯一归属行)
	if ipStr != "" {
		ws = append(ws, AssetWrite{Kind: "ip", IPReq: db.UpsertIPReq{
			IP: ipStr, TaskID: taskID, CompanyID: companyID,
			Country: r.Country, City: r.City, ASN: r.ASN, Org: r.Org,
			SourceType: sourceType, SourceDetail: sourceDetail, BatchKey: batchKey,
		}})
	}
	return ws
}

// ensureHTTPURL 补全无 scheme 的 host:port(FOFA host 列),并拒绝解析不出
// Host 的脏值;返回空串时调用方回退到 serviceURL。
func ensureHTTPURL(raw, protocol string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if !strings.Contains(raw, "://") {
		p := protocol
		if p != "http" && p != "https" {
			p = "http"
		}
		raw = p + "://" + strings.TrimPrefix(raw, "//")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return ""
	}
	return raw
}

// serviceURL 由 protocol+host+port 拼服务 URL;非默认端口显式带上。
func serviceURL(protocol, domain, ip string, port int) string {
	host := domain
	if host == "" {
		host = ip
	}
	if host == "" {
		return ""
	}
	defaultPort := port == 80 && protocol == "http" || port == 443 && protocol == "https"
	hostPort := host
	if port > 0 && !defaultPort {
		hostPort = net.JoinHostPort(host, fmt.Sprint(port))
	}
	return protocol + "://" + hostPort + "/"
}

func intPtr(n int) *int {
	if n == 0 {
		return nil
	}
	return &n
}

// SimpleQuery 把域名/IP 翻译成各平台的等价查询(简单模式);其余形态报错,
// 引导用户切语法模式直输。
func SimpleQuery(engine, target string) (string, error) {
	if _, ok := Get(engine); !ok {
		return "", fmt.Errorf("未知引擎: %s", engine)
	}
	target = strings.TrimSpace(strings.ToLower(target))
	if target == "" {
		return "", errors.New("目标不能为空")
	}
	if ip := net.ParseIP(target); ip != nil {
		switch engine {
		case "fofa", "hunter":
			return fmt.Sprintf("ip=%q", target), nil
		case "quake":
			return fmt.Sprintf("ip:%q", target), nil
		case "shodan":
			return "ip:" + target, nil
		}
	}
	if isHostname(target) {
		switch engine {
		case "fofa":
			return fmt.Sprintf("domain=%q", target), nil
		case "hunter":
			return fmt.Sprintf("domain.suffix=%q", target), nil
		case "quake":
			return fmt.Sprintf("domain:%q", target), nil
		case "shodan":
			return "hostname:" + target, nil
		}
	}
	return "", fmt.Errorf("无法识别的目标 %q:请输入域名或 IP,或切换到语法模式直输平台查询", target)
}

func isHostname(s string) bool {
	if !strings.Contains(s, ".") {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c == '.' || c == '-' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9') {
			return false
		}
	}
	return !strings.HasPrefix(s, ".") && !strings.HasSuffix(s, ".") && !strings.Contains(s, "..")
}
