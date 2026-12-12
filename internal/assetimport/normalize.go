package assetimport

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"unicode/utf8"
)

// normalize limits (design §5 反目标红线)
const (
	maxBannerBytes   = 2 << 10 // 2KB
	maxExtraBytes    = 8 << 10 // 8KB 序列化总量
	maxExtraStrBytes = 2 << 10 // extra 单值 2KB
	priorityExtraKey = "cert"  // 超限时保留优先级最高的键
)

// truncateRunes 截到 n 个字节,rune 边界安全。
func truncateRunes(s string, n int) string {
	if len(s) <= n {
		return s
	}
	cut := s[:n]
	for !utf8.ValidString(cut) && len(cut) > 0 {
		cut = cut[:len(cut)-1]
	}
	return cut
}

// NormalizeRecord 就地截断超长字段:Banner 2KB;Extra 单值 2KB、序列化总量
// 8KB(超限时从低优先级键开始丢弃,保留 cert/icp 一类高价值键)。
func NormalizeRecord(r *EngineRecord) {
	r.Banner = truncateRunes(r.Banner, maxBannerBytes)
	for k, v := range r.Extra {
		if s, ok := v.(string); ok {
			r.Extra[k] = truncateRunes(s, maxExtraStrBytes)
		}
	}
	for len(r.Extra) > 0 {
		b, err := json.Marshal(r.Extra)
		if err == nil && len(b) <= maxExtraBytes {
			break
		}
		// 从最大的非高优先级键开始丢(曾按 map 随机迭代选键,会先丢掉
		// protocol 一类小键,徒损信息且令测试抖动)。cert/icp 保留。
		dropKey := ""
		var dropSize int
		for k, v := range r.Extra {
			if k == priorityExtraKey || k == "icp" {
				continue
			}
			vb, err := json.Marshal(v)
			if err != nil {
				vb = []byte("null")
			}
			if dropKey == "" || len(vb) > dropSize {
				dropKey, dropSize = k, len(vb)
			}
		}
		if dropKey == "" {
			break // 只剩高优先级键,宁可超限也不丢
		}
		delete(r.Extra, dropKey)
	}
	if len(r.Extra) == 0 {
		r.Extra = nil
	}
}

// normalizeRecord 是包内快捷入口。
func normalizeRecord(r *EngineRecord) { NormalizeRecord(r) }

// validateSearchArgs 校验引擎查询入参。
func validateSearchArgs(query string, page, size int) error {
	if strings.TrimSpace(query) == "" {
		return errors.New("查询语句不能为空")
	}
	if page < 1 {
		return errors.New("page 必须 >= 1")
	}
	if size < 1 || size > 10000 {
		return errors.New("size 必须 1..10000")
	}
	return nil
}

// trimLimit 组合校验(命名对齐 adapter 调用处)。
func trimLimit(query string, size, page int) (string, error) {
	if err := validateSearchArgs(query, page, size); err != nil {
		return "", err
	}
	return strings.TrimSpace(query), nil
}

// truncateErrBody 把错误响应体截到 200 字符供错误信息携带(不含凭据)。
func truncateErrBody(b []byte) string {
	return truncateRunes(strings.TrimSpace(string(b)), 200)
}

// wrapTransportErr 包装 client().Do 的传输层错误。Go 的 *url.Error 会把完整
// 请求 URL(FOFA/Hunter/Shodan 的查询串里带凭据)嵌进错误文本——这里剥离
// URL 只留底层原因,满足「key 不进任何错误信息」红线(终审 Critical#2)。
func wrapTransportErr(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return fmt.Errorf("无法连接目标(%s): %v", ue.Op, ue.Err)
	}
	return err
}
