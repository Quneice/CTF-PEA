package tunproxy

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// BinaryInfo is the resolved mihomo/wintun pair.
type BinaryInfo struct {
	MihomoPath    string
	MihomoVersion string
	WintunPath    string
}

// DiscoverDeps are injectable OS primitives for Discover.
type DiscoverDeps struct {
	Getenv   func(string) string
	Stat     func(string) (os.FileInfo, error)
	LookPath func(string) (string, error)
	Run      func(ctx context.Context, name string, args ...string) ([]byte, error)
}

// DefaultDiscoverDeps uses the real process environment and filesystem.
var DefaultDiscoverDeps = DiscoverDeps{
	Getenv:   os.Getenv,
	Stat:     os.Stat,
	LookPath: exec.LookPath,
	Run: func(ctx context.Context, name string, args ...string) ([]byte, error) {
		cmd := exec.CommandContext(ctx, name, args...)
		return cmd.CombinedOutput()
	},
}

// MinMihomoVersion is the minimum mihomo version whose config/environment
// contract this package relies on (dns-mode, strict-route, process rules).
const MinMihomoVersion = "1.19.0"

var versionRe = regexp.MustCompile(`(?i)\bv?(\d+\.\d+\.\d+)\b`)

// ParseVersion extracts the first semantic version triple from `mihomo -v`.
func ParseVersion(out string) (string, bool) {
	m := versionRe.FindStringSubmatch(out)
	if len(m) != 2 {
		return "", false
	}
	return m[1], true
}

func parseSemver(v string) ([3]int, bool) {
	parts := strings.Split(v, ".")
	if len(parts) != 3 {
		return [3]int{}, false
	}
	var out [3]int
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil {
			return [3]int{}, false
		}
		out[i] = n
	}
	return out, true
}

func versionAtLeast(have, minimum string) bool {
	h, ok1 := parseSemver(have)
	m, ok2 := parseSemver(minimum)
	if !ok1 || !ok2 {
		return false
	}
	for i := 0; i < 3; i++ {
		if h[i] != m[i] {
			return h[i] > m[i]
		}
	}
	return true
}

func isRegularFile(deps DiscoverDeps, path string) bool {
	path = strings.TrimSpace(path)
	if path == "" {
		return false
	}
	fi, err := deps.Stat(path)
	return err == nil && fi != nil && !fi.IsDir()
}

// Discover resolves mihomo in the documented order, probes its version and
// requires wintun.dll next to it.
func Discover(ctx context.Context, settingPath, exeDir string, deps DiscoverDeps) (BinaryInfo, error) {
	explicit := strings.TrimSpace(deps.Getenv("CTF_PENTEST_MIHOMO_PATH"))
	setting := strings.TrimSpace(settingPath)
	var candidates []string
	if explicit != "" {
		if !isRegularFile(deps, explicit) {
			return BinaryInfo{}, Errorf(CodeMihomoMissing, "未找到 mihomo（CTF_PENTEST_MIHOMO_PATH=%s）", explicit)
		}
		candidates = append(candidates, explicit)
	} else if setting != "" {
		if !isRegularFile(deps, setting) {
			return BinaryInfo{}, Errorf(CodeMihomoMissing, "未找到 mihomo（设置路径 %s）", setting)
		}
		candidates = append(candidates, setting)
	}
	if exeDir != "" {
		candidates = append(candidates,
			filepath.Join(exeDir, "mihomo.exe"),
			filepath.Join(exeDir, "build", "bin", "mihomo.exe"),
		)
	}
	var found string
	for _, c := range candidates {
		if isRegularFile(deps, c) {
			found = c
			break
		}
	}
	if found == "" {
		if p, err := deps.LookPath("mihomo.exe"); err == nil && isRegularFile(deps, p) {
			found = p
		}
	}
	if found == "" {
		return BinaryInfo{}, Errorf(CodeMihomoMissing, "未找到 mihomo.exe（请放入应用目录或配置 tun_mihomo_path）")
	}

	out, err := deps.Run(ctx, found, "-v")
	if err != nil {
		return BinaryInfo{}, Errorf(CodeMihomoInvalid, "无法运行 mihomo 版本探测: %v", err)
	}
	version, ok := ParseVersion(string(out))
	if !ok {
		return BinaryInfo{}, Errorf(CodeMihomoInvalid, "无法解析 mihomo 版本输出: %s", strings.TrimSpace(string(out)))
	}
	if !versionAtLeast(version, MinMihomoVersion) {
		return BinaryInfo{}, Errorf(CodeMihomoInvalid, "mihomo 版本过低: %s（需要 >= %s）", version, MinMihomoVersion)
	}
	wintun := filepath.Join(filepath.Dir(found), "wintun.dll")
	if !isRegularFile(deps, wintun) {
		return BinaryInfo{}, Errorf(CodeWintunMissing, "缺少 wintun.dll：请放到 mihomo 同目录 %s", filepath.Dir(found))
	}
	return BinaryInfo{MihomoPath: found, MihomoVersion: version, WintunPath: wintun}, nil
}
