package server

import (
	"reflect"
	"strings"
	"testing"
)

func TestParseFuzzPositions(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want []string
	}{
		{"有序去重", "GET {{a}}/?x={{b}} HTTP/1.1\r\nHost: h\r\nX-T: {{a}}\r\n\r\n{{b}}", []string{"a", "b"}},
		{"带空白", "GET /{{ pwd }} HTTP/1.1\r\n\r\n", []string{"pwd"}},
		{"非法名忽略", "GET /{{bad name!}}/{{ok_1}} HTTP/1.1\r\n\r\n", []string{"ok_1"}},
		{"无占位符", "GET / HTTP/1.1\r\n\r\n", []string{}},
		{"超长名忽略", "GET /{{" + strings.Repeat("a", 65) + "}} HTTP/1.1\r\n\r\n", []string{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ParseFuzzPositions(tc.raw)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("got %v want %v", got, tc.want)
			}
		})
	}
}

func TestCountFuzzCombos(t *testing.T) {
	cases := []struct {
		name string
		mode FuzzMode
		lens []int
		want int
	}{
		{"sniper 求和", FuzzSniper, []int{2, 3}, 5},
		{"ram 单字典", FuzzBatteringRam, []int{4}, 4},
		{"pitchfork 取最小", FuzzPitchfork, []int{2, 5, 7}, 2},
		{"bomb 乘积", FuzzClusterBomb, []int{2, 3}, 6},
		{"任一为 0", FuzzClusterBomb, []int{2, 0}, 0},
		{"空位置", FuzzSniper, nil, 0},
		{"ram 空", FuzzBatteringRam, []int{}, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := CountFuzzCombos(tc.mode, tc.lens); got != tc.want {
				t.Fatalf("mode=%s lens=%v got %d want %d", tc.mode, tc.lens, got, tc.want)
			}
		})
	}
}

func TestBuildFuzzCombos(t *testing.T) {
	t.Run("sniper 单位置轮流其余保持空", func(t *testing.T) {
		got, err := BuildFuzzCombos(FuzzSniper, []string{"u", "p"}, map[string][]string{
			"u": {"a1", "a2"}, "p": {"b1"},
		})
		if err != nil {
			t.Fatal(err)
		}
		want := []map[string]string{
			{"u": "a1"}, {"u": "a2"}, {"p": "b1"},
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("got %v want %v", got, want)
		}
	})
	t.Run("ram 同 payload 填全部位置", func(t *testing.T) {
		got, err := BuildFuzzCombos(FuzzBatteringRam, []string{"u", "p"}, map[string][]string{
			"u": {"a1", "a2"}, "p": {"a1", "a2"},
		})
		if err != nil {
			t.Fatal(err)
		}
		want := []map[string]string{
			{"u": "a1", "p": "a1"}, {"u": "a2", "p": "a2"},
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("got %v want %v", got, want)
		}
	})
	t.Run("pitchfork 并行配对取最短", func(t *testing.T) {
		got, err := BuildFuzzCombos(FuzzPitchfork, []string{"u", "p"}, map[string][]string{
			"u": {"a1", "a2", "a3"}, "p": {"b1", "b2"},
		})
		if err != nil {
			t.Fatal(err)
		}
		want := []map[string]string{
			{"u": "a1", "p": "b1"}, {"u": "a2", "p": "b2"},
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("got %v want %v", got, want)
		}
	})
	t.Run("bomb 笛卡尔积", func(t *testing.T) {
		got, err := BuildFuzzCombos(FuzzClusterBomb, []string{"u", "p"}, map[string][]string{
			"u": {"a1", "a2"}, "p": {"b1", "b2", "b3"},
		})
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 6 {
			t.Fatalf("want 6 combos got %d: %v", len(got), got)
		}
		wantFirst := []map[string]string{{"u": "a1", "p": "b1"}, {"u": "a1", "p": "b2"}}
		if !reflect.DeepEqual(got[:2], wantFirst) {
			t.Fatalf("顺序不符: %v", got[:2])
		}
	})
	t.Run("sets 键失配报错", func(t *testing.T) {
		if _, err := BuildFuzzCombos(FuzzSniper, []string{"u"}, map[string][]string{"x": {"a"}}); err == nil {
			t.Fatal("缺 u 多 x 应报错")
		}
	})
	t.Run("超 16 位置报错", func(t *testing.T) {
		positions := make([]string, 17)
		sets := map[string][]string{}
		for i := range positions {
			name := string(rune('a' + i))
			positions[i] = name
			sets[name] = []string{"x"}
		}
		if _, err := BuildFuzzCombos(FuzzSniper, positions, sets); err == nil {
			t.Fatal("17 位置应报错")
		}
	})
	t.Run("空位置返回空", func(t *testing.T) {
		got, err := BuildFuzzCombos(FuzzSniper, nil, map[string][]string{})
		if err != nil || got != nil {
			t.Fatalf("got %v err %v", got, err)
		}
	})
}

func TestApplyFuzzTemplate(t *testing.T) {
	t.Run("同名多出现全替换", func(t *testing.T) {
		raw := "POST {{base}}/login HTTP/1.1\r\nHost: {{base}}\r\nContent-Length: 5\r\n\r\nu=x&p={{base}}"
		got := ApplyFuzzTemplate(raw, map[string]string{"base": "h1"})
		for _, want := range []string{"POST h1/login", "Host: h1", "u=x&p=h1"} {
			if !strings.Contains(got, want) {
				t.Fatalf("缺 %q: %q", want, got)
			}
		}
		if strings.Contains(got, "{{base}}") {
			t.Fatalf("仍有残留占位符: %q", got)
		}
	})
	t.Run("含 CL 头按替换后 body 重算", func(t *testing.T) {
		raw := "POST /login HTTP/1.1\r\nHost: h\r\nContent-Length: 3\r\n\r\nabc"
		got := ApplyFuzzTemplate(raw, map[string]string{})
		if !strings.Contains(got, "Content-Length: 3") {
			t.Fatalf("CL 应保持: %q", got)
		}
		raw2 := "POST /login HTTP/1.1\r\nHost: h\r\nContent-Length: 3\r\n\r\n{{p}}"
		got2 := ApplyFuzzTemplate(raw2, map[string]string{"p": "12345678"})
		if !strings.Contains(got2, "Content-Length: 8") {
			t.Fatalf("CL 应重算为 8: %q", got2)
		}
	})
	t.Run("无 CL 头不新增", func(t *testing.T) {
		raw := "GET /{{p}} HTTP/1.1\r\nHost: h\r\n\r\n"
		got := ApplyFuzzTemplate(raw, map[string]string{"p": "x"})
		if strings.Contains(got, "Content-Length") {
			t.Fatalf("不应新增 CL: %q", got)
		}
	})
	t.Run("空 combo 原样返回", func(t *testing.T) {
		raw := "GET / HTTP/1.1\r\nHost: h\r\n\r\n"
		if got := ApplyFuzzTemplate(raw, map[string]string{}); got != raw {
			t.Fatalf("got %q", got)
		}
	})
}

func TestCountFuzzCombosOverflowSaturates(t *testing.T) {
	// 16384^5 溢出 int64 后 ≡ 0:此前会骗过上限校验然后物化天文数字组合。
	got := CountFuzzCombos(FuzzClusterBomb, []int{16384, 16384, 16384, 16384, 16384})
	if got <= FuzzMaxCombos {
		t.Fatalf("溢出组合应返回超限值, got %d", got)
	}
	if got != 268435456 { // 1→16384→16384² 即超限,饱和返回 16384²
		t.Fatalf("饱和值应为 16384², got %d", got)
	}
}

func TestApplyFuzzTemplateWhitespaceAndSinglePass(t *testing.T) {
	t.Run("带空白占位符同样被替换", func(t *testing.T) {
		raw := "GET /{{ pwd }} HTTP/1.1\r\nHost: h\r\n\r\n"
		got := ApplyFuzzTemplate(raw, map[string]string{"pwd": "admin"})
		if !strings.Contains(got, "GET /admin") || strings.Contains(got, "{{") {
			t.Fatalf("空白占位符应被替换: %q", got)
		}
	})
	t.Run("payload 值不被二次替换", func(t *testing.T) {
		got := ApplyFuzzTemplate("GET /{{a}} HTTP/1.1\r\nHost: h\r\n\r\n", map[string]string{"a": "{{b}}"})
		if got != "GET /{{b}} HTTP/1.1\r\nHost: h\r\n\r\n" {
			t.Fatalf("payload 应作为字面量: %q", got)
		}
	})
}
