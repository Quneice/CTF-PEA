package server

import (
	"fmt"
	"regexp"
	"strings"
)

// HTTP 爆破（Burp Intruder 类）纯逻辑层:占位符解析、攻击模式组合、模板替换。
// 无 IO、无锁,全部可表驱动测试;会话/发送在 fuzzer_session.go / fuzzer.go。

type FuzzMode string

const (
	FuzzSniper        FuzzMode = "sniper"
	FuzzBatteringRam  FuzzMode = "battering_ram"
	FuzzPitchfork     FuzzMode = "pitchfork"
	FuzzClusterBomb   FuzzMode = "cluster_bomb"
	FuzzMaxPositions  int      = 16
	FuzzMaxCombos     int      = 100_000
	FuzzMaxPayloadLen int      = 64 << 10 // 64KiB/条
)

var fuzzPositionRe = regexp.MustCompile(`\{\{\s*([A-Za-z0-9_-]{1,64})\s*\}\}`)

// fuzzCaptchaRe 验证码占位符(含空白写法);ReplaceAllLiteralString 时 value
// 作为字面量(不解析 $1 之类引用)。
var fuzzCaptchaRe = regexp.MustCompile(`\{\{\s*captcha\s*\}\}`)

// ParseFuzzPositions 按出现顺序去重提取模板中的占位符名。
func ParseFuzzPositions(raw string) []string {
	seen := map[string]struct{}{}
	out := []string{}
	for _, m := range fuzzPositionRe.FindAllStringSubmatch(raw, -1) {
		name := m[1]
		if _, ok := seen[name]; ok {
			continue
		}
		seen[name] = struct{}{}
		out = append(out, name)
	}
	return out
}

// CountFuzzCombos 按模式计算组合总数(不物化)。
// lens 与 positions 一一对应。
func CountFuzzCombos(mode FuzzMode, lens []int) int {
	switch mode {
	case FuzzSniper:
		total := 0
		for _, n := range lens {
			total += n
		}
		return total
	case FuzzBatteringRam:
		if len(lens) == 0 {
			return 0
		}
		return lens[0]
	case FuzzPitchfork:
		if len(lens) == 0 {
			return 0
		}
		min := lens[0]
		for _, n := range lens[1:] {
			if n < min {
				min = n
			}
		}
		return min
	case FuzzClusterBomb:
		if len(lens) == 0 {
			return 0
		}
		total := 1
		for _, n := range lens {
			if n == 0 {
				return 0
			}
			total *= n
			// 饱和:乘积超过上限即提前返回,防止 int64 溢出绕过上限校验
			// (如 16384^5 ≡ 0 mod 2^64,会让校验放行天文数字物化)。
			if total > FuzzMaxCombos {
				return total
			}
		}
		return total
	default:
		return 0
	}
}

// BuildFuzzCombos 物化全部组合;每个 combo 是 位置→payload(未命中的位置键缺席 = 保持模板原值)。
func BuildFuzzCombos(mode FuzzMode, positions []string, sets map[string][]string) ([]map[string]string, error) {
	if len(positions) == 0 {
		return nil, nil
	}
	if len(positions) > FuzzMaxPositions {
		return nil, fmt.Errorf("位置数超过上限 %d", FuzzMaxPositions)
	}
	for _, p := range positions {
		if _, ok := sets[p]; !ok {
			return nil, fmt.Errorf("位置 %q 缺少 payload 集", p)
		}
	}
	for name := range sets {
		found := false
		for _, p := range positions {
			if p == name {
				found = true
				break
			}
		}
		if !found {
			return nil, fmt.Errorf("payload 集 %q 在模板中不存在", name)
		}
	}

	switch mode {
	case FuzzSniper:
		var out []map[string]string
		for _, p := range positions {
			for _, v := range sets[p] {
				out = append(out, map[string]string{p: v})
			}
		}
		return out, nil
	case FuzzBatteringRam:
		// 全部位置共用同一 payload 集;以第一个位置的集为准。
		shared := sets[positions[0]]
		out := make([]map[string]string, 0, len(shared))
		for _, v := range shared {
			combo := map[string]string{}
			for _, p := range positions {
				combo[p] = v
			}
			out = append(out, combo)
		}
		return out, nil
	case FuzzPitchfork:
		minLen := len(sets[positions[0]])
		for _, p := range positions[1:] {
			if n := len(sets[p]); n < minLen {
				minLen = n
			}
		}
		out := make([]map[string]string, 0, minLen)
		for i := 0; i < minLen; i++ {
			combo := map[string]string{}
			for _, p := range positions {
				combo[p] = sets[p][i]
			}
			out = append(out, combo)
		}
		return out, nil
	case FuzzClusterBomb:
		total := CountFuzzCombos(mode, dictLens(positions, sets))
		out := make([]map[string]string, 0, total)
		// 递归展开:第 i 层遍历 positions[i] 的 payload。
		var walk func(idx int, combo map[string]string)
		walk = func(idx int, combo map[string]string) {
			if idx == len(positions) {
				cp := make(map[string]string, len(combo))
				for k, v := range combo {
					cp[k] = v
				}
				out = append(out, cp)
				return
			}
			for _, v := range sets[positions[idx]] {
				combo[positions[idx]] = v
				walk(idx+1, combo)
			}
		}
		walk(0, map[string]string{})
		return out, nil
	default:
		return nil, fmt.Errorf("未知攻击模式: %q", mode)
	}
}

func dictLens(positions []string, sets map[string][]string) []int {
	lens := make([]int, len(positions))
	for i, p := range positions {
		lens[i] = len(sets[p])
	}
	return lens
}

// substituteFuzz 把 combo 中每个位置的全部出现点替换进模板(单趟扫描,
// payload 值作为字面量不二次替换)。
func substituteFuzz(raw string, combo map[string]string) string {
	if len(combo) == 0 {
		return raw
	}
	return fuzzPositionRe.ReplaceAllStringFunc(raw, func(m string) string {
		name := fuzzPositionRe.FindStringSubmatch(m)[1]
		if v, ok := combo[name]; ok {
			return v
		}
		return m
	})
}

// recomputeFuzzCL 若头部声明了 Content-Length,按替换后 body 长度重算。
func recomputeFuzzCL(out string) string {
	sep := strings.Index(out, "\r\n\r\n")
	if sep < 0 {
		return out
	}
	head, body := out[:sep], out[sep+4:]
	if !fuzzHasContentLength(head) {
		return out
	}
	head = fuzzCLHeaderRe.ReplaceAllString(head, fmt.Sprintf("Content-Length: %d", len(body)))
	return head + "\r\n\r\n" + body
}

// ApplyFuzzTemplate 替换 + CL 重算(带空白写法 {{ name }} 同样命中)。
func ApplyFuzzTemplate(raw string, combo map[string]string) string {
	if len(combo) == 0 {
		return raw
	}
	out := substituteFuzz(raw, combo)
	return recomputeFuzzCL(out)
}

var (
	fuzzCLHeaderRe = regexp.MustCompile(`(?im)^content-length:[^\r\n]*`)
	fuzzHasCLRe    = regexp.MustCompile(`(?im)^content-length:`)
)

func fuzzHasContentLength(head string) bool {
	return fuzzHasCLRe.MatchString(head)
}
