package desktop

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func probeOf(v bool) func() bool {
	return func() bool { return v }
}

func TestBuildArgs(t *testing.T) {
	cases := []struct {
		name      string
		profile   string
		proxyAddr string
		startURL  string
		want      []string
	}{
		{
			name:      "常规启动",
			profile:   `C:\data\browser-profile`,
			proxyAddr: "127.0.0.1:8888",
			startURL:  "http://10.0.0.1:8080/",
			want: []string{
				`--user-data-dir=C:\data\browser-profile`,
				"--proxy-server=127.0.0.1:8888",
				"--ignore-certificate-errors",
				"--no-first-run",
				"--no-default-browser-check",
				"http://10.0.0.1:8080/",
			},
		},
		{
			name:      "带空格路径",
			profile:   `C:\Users\test user\AppData\browser-profile`,
			proxyAddr: "127.0.0.1:8080",
			startURL:  "http://example.com/admin",
			want: []string{
				`--user-data-dir=C:\Users\test user\AppData\browser-profile`,
				"--proxy-server=127.0.0.1:8080",
				"--ignore-certificate-errors",
				"--no-first-run",
				"--no-default-browser-check",
				"http://example.com/admin",
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := buildBrowserArgs(tc.profile, tc.proxyAddr, tc.startURL)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("args mismatch:\n got: %v\nwant: %v", got, tc.want)
			}
		})
	}
}

func TestDetectOrder(t *testing.T) {
	cases := []struct {
		name     string
		cands    []BrowserCandidate
		wantPath string
		wantErr  bool
	}{
		{
			name: "全无候选返回错误",
			cands: []BrowserCandidate{
				{Name: "Chromium", Path: "portable", Source: "portable", Probe: probeOf(false)},
				{Name: "Edge", Path: "edge", Source: "edge", Probe: probeOf(false)},
				{Name: "Chrome", Path: "chrome", Source: "chrome", Probe: probeOf(false)},
				{Name: "Chromium", Path: "inpath", Source: "path", Probe: probeOf(false)},
			},
			wantErr: true,
		},
		{
			name: "便携 Chromium 最优先",
			cands: []BrowserCandidate{
				{Name: "Chromium", Path: "portable", Source: "portable", Probe: probeOf(true)},
				{Name: "Edge", Path: "edge", Source: "edge", Probe: probeOf(true)},
				{Name: "Chrome", Path: "chrome", Source: "chrome", Probe: probeOf(true)},
			},
			wantPath: "portable",
		},
		{
			name: "Edge 次选",
			cands: []BrowserCandidate{
				{Name: "Chromium", Path: "portable", Source: "portable", Probe: probeOf(false)},
				{Name: "Edge", Path: "edge", Source: "edge", Probe: probeOf(true)},
				{Name: "Chrome", Path: "chrome", Source: "chrome", Probe: probeOf(true)},
			},
			wantPath: "edge",
		},
		{
			name: "Chrome 兜底",
			cands: []BrowserCandidate{
				{Name: "Chromium", Path: "portable", Source: "portable", Probe: probeOf(false)},
				{Name: "Edge", Path: "edge", Source: "edge", Probe: probeOf(false)},
				{Name: "Chrome", Path: "chrome", Source: "chrome", Probe: probeOf(true)},
			},
			wantPath: "chrome",
		},
		{
			name: "PATH 最后",
			cands: []BrowserCandidate{
				{Name: "Chromium", Path: "portable", Source: "portable", Probe: probeOf(false)},
				{Name: "Edge", Path: "edge", Source: "edge", Probe: probeOf(false)},
				{Name: "Chrome", Path: "chrome", Source: "chrome", Probe: probeOf(false)},
				{Name: "Chromium", Path: "inpath", Source: "path", Probe: probeOf(true)},
			},
			wantPath: "inpath",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			info, err := detectBrowser(tc.cands)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("期望错误, got %+v", info)
				}
				return
			}
			if err != nil {
				t.Fatalf("意外错误: %v", err)
			}
			if info.Path != tc.wantPath {
				t.Fatalf("命中顺序错误: want %q got %+v", tc.wantPath, info)
			}
			if info.Name == "" || info.Source == "" {
				t.Fatalf("BrowserInfo 缺 Name/Source: %+v", info)
			}
		})
	}
}

// captureRecorder 记录 captureControl 各方法的调用顺序。
type captureRecorder struct {
	order []string
	on    bool
	addr  string
}

func newCaptureRecorder(initiallyOn bool, addr string) *captureRecorder {
	return &captureRecorder{on: initiallyOn, addr: addr}
}

func (c *captureRecorder) control() CaptureControl {
	return CaptureControl{
		Enabled: func() bool { return c.on },
		Enable: func() error {
			c.order = append(c.order, "enable")
			c.on = true
			return nil
		},
		ProxyAddr: func() string {
			c.order = append(c.order, "addr")
			return c.addr
		},
	}
}

func TestLaunchEnablesCaptureFirst(t *testing.T) {
	rec := newCaptureRecorder(false, "127.0.0.1:8888")
	var startedExe string
	var startedArgs []string
	starter := func(exe string, args []string) (int, error) {
		rec.order = append(rec.order, "start")
		startedExe, startedArgs = exe, args
		return 4321, nil
	}
	cands := []BrowserCandidate{{Name: "Chrome", Path: "fakechrome.exe", Source: "chrome", Probe: probeOf(true)}}

	res, err := launchBrowser("http://example.com/", cands, rec.control(), `C:\prof`, starter)
	if err != nil {
		t.Fatalf("launch: %v", err)
	}
	if res.Pid != 4321 || res.BrowserPath != "fakechrome.exe" || res.ProfileDir != `C:\prof` || res.ProxyAddr != "127.0.0.1:8888" {
		t.Fatalf("启动结果不符: %+v", res)
	}
	if reflect.DeepEqual(rec.order, []string{"enable", "addr", "start"}) == false {
		t.Fatalf("调用顺序应为 enable→addr→start: %v", rec.order)
	}
	if startedExe != "fakechrome.exe" {
		t.Fatalf("starter 应收到命中的浏览器路径: %q", startedExe)
	}
	if len(startedArgs) == 0 || startedArgs[len(startedArgs)-1] != "http://example.com/" {
		t.Fatalf("起始 URL 应为最后一个参数: %v", startedArgs)
	}
}

func TestLaunchSkipsEnableWhenCaptureOn(t *testing.T) {
	rec := newCaptureRecorder(true, "127.0.0.1:8888")
	starter := func(exe string, args []string) (int, error) {
		rec.order = append(rec.order, "start")
		return 7, nil
	}
	cands := []BrowserCandidate{{Name: "Chrome", Path: "fakechrome.exe", Source: "chrome", Probe: probeOf(true)}}

	if _, err := launchBrowser("http://example.com/", cands, rec.control(), `C:\prof`, starter); err != nil {
		t.Fatalf("launch: %v", err)
	}
	for _, step := range rec.order {
		if step == "enable" {
			t.Fatalf("捕获已开启时不应重复 enable: %v", rec.order)
		}
	}
}

func TestLaunchRejectsEmptyURL(t *testing.T) {
	rec := newCaptureRecorder(false, "127.0.0.1:8888")
	started := false
	starter := func(exe string, args []string) (int, error) { started = true; return 1, nil }
	cands := []BrowserCandidate{{Name: "Chrome", Path: "fakechrome.exe", Source: "chrome", Probe: probeOf(true)}}

	if _, err := launchBrowser("   ", cands, rec.control(), `C:\prof`, starter); err == nil {
		t.Fatal("空起始 URL 应报错")
	}
	if started {
		t.Fatal("报错时不应启动进程")
	}
	if len(rec.order) != 0 {
		t.Fatalf("报错时不应触碰捕获开关: %v", rec.order)
	}
}

func TestLaunchWithoutBrowserKeepsCaptureOff(t *testing.T) {
	rec := newCaptureRecorder(false, "127.0.0.1:8888")
	starter := func(exe string, args []string) (int, error) { return 1, nil }
	cands := []BrowserCandidate{{Name: "Chrome", Path: "fakechrome.exe", Source: "chrome", Probe: probeOf(false)}}

	if _, err := launchBrowser("http://example.com/", cands, rec.control(), `C:\prof`, starter); err == nil {
		t.Fatal("无可用浏览器应报错")
	}
	if len(rec.order) != 0 {
		t.Fatalf("无浏览器时不应触碰捕获开关: %v", rec.order)
	}
}

func TestBuildArgsContainsCertIgnore(t *testing.T) {
	args := buildBrowserArgs("p", "a", "http://x/")
	joined := strings.Join(args, " ")
	for _, flag := range []string{"--ignore-certificate-errors", "--no-first-run", "--no-default-browser-check"} {
		if !strings.Contains(joined, flag) {
			t.Fatalf("缺参数 %s: %v", flag, args)
		}
	}
}

// Wails 绑定用 json.Marshal 序列化返回值(无 camelCase 转换),字段名必须
// 与前端 vite-env.d.ts 手写声明的小驼峰一致,否则前端读到 undefined。
func TestBindingResultsJSONLowerCamel(t *testing.T) {
	b, err := json.Marshal(BrowserLaunchResult{BrowserPath: "p", ProfileDir: "d", ProxyAddr: "a", Pid: 7})
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"browserPath", "profileDir", "proxyAddr", "pid"} {
		if _, ok := m[k]; !ok {
			t.Fatalf("BrowserLaunchResult 缺小驼峰 key %q: %s", k, b)
		}
	}
	bi, err := json.Marshal(BrowserInfo{Path: "x", Name: "n", Source: "s"})
	if err != nil {
		t.Fatal(err)
	}
	var mi map[string]any
	if err := json.Unmarshal(bi, &mi); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"path", "name", "source"} {
		if _, ok := mi[k]; !ok {
			t.Fatalf("BrowserInfo 缺小驼峰 key %q: %s", k, bi)
		}
	}
}
