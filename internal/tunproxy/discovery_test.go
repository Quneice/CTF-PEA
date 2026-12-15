package tunproxy

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type fakeFileInfo struct {
	name string
	dir  bool
}

func (f fakeFileInfo) Name() string       { return f.name }
func (f fakeFileInfo) Size() int64        { return 0 }
func (f fakeFileInfo) Mode() os.FileMode  { return 0o644 }
func (f fakeFileInfo) ModTime() time.Time { return time.Time{} }
func (f fakeFileInfo) IsDir() bool        { return f.dir }
func (f fakeFileInfo) Sys() any           { return nil }

func discoverDeps(files map[string]bool, lookPath string, runOut string, runErr error, ran *string) DiscoverDeps {
	return DiscoverDeps{
		Getenv: func(key string) string {
			if key == "CTF_PENTEST_MIHOMO_PATH" {
				for p := range files {
					if filepath.Base(p) == "env-mihomo.exe" {
						return p
					}
				}
			}
			return ""
		},
		Stat: func(path string) (os.FileInfo, error) {
			if files[path] {
				return fakeFileInfo{name: filepath.Base(path), dir: false}, nil
			}
			return nil, os.ErrNotExist
		},
		LookPath: func(name string) (string, error) {
			if lookPath != "" {
				return lookPath, nil
			}
			return "", errors.New("not found")
		},
		Run: func(ctx context.Context, name string, args ...string) ([]byte, error) {
			if ran != nil {
				*ran = name
			}
			return []byte(runOut), runErr
		},
	}
}

func TestDiscoverResolutionOrder(t *testing.T) {
	exeDir := t.TempDir()
	exe := filepath.Join(exeDir, "mihomo.exe")
	exeBuild := filepath.Join(exeDir, "build", "bin", "mihomo.exe")
	exeBuildDir := filepath.Dir(exeBuild)
	exeDirWintun := filepath.Join(exeDir, "wintun.dll")
	exeBuildWintun := filepath.Join(exeBuildDir, "wintun.dll")
	settingPath := filepath.Join(t.TempDir(), "setting-mihomo.exe")
	settingDir := filepath.Dir(settingPath)
	envPath := filepath.Join(t.TempDir(), "env-mihomo.exe")
	envDir := filepath.Dir(envPath)
	pathDir := t.TempDir()
	pathMihomo := filepath.Join(pathDir, "mihomo.exe")
	pathWintun := filepath.Join(pathDir, "wintun.dll")

	cases := []struct {
		name       string
		files      map[string]bool
		setting    string
		lookPath   string
		wantPath   string
		wantWintun string
	}{
		{
			name: "env wins",
			files: map[string]bool{
				envPath: true, filepath.Join(envDir, "wintun.dll"): true,
				settingPath: true, filepath.Join(settingDir, "wintun.dll"): true,
				exe: true, exeDirWintun: true,
				pathMihomo: true, pathWintun: true,
			},
			setting:    settingPath,
			lookPath:   pathMihomo,
			wantPath:   envPath,
			wantWintun: filepath.Join(envDir, "wintun.dll"),
		},
		{
			name: "setting wins over exe",
			files: map[string]bool{
				settingPath: true, filepath.Join(settingDir, "wintun.dll"): true,
				exe: true, exeDirWintun: true,
				pathMihomo: true, pathWintun: true,
			},
			setting:    settingPath,
			lookPath:   pathMihomo,
			wantPath:   settingPath,
			wantWintun: filepath.Join(settingDir, "wintun.dll"),
		},
		{
			name: "exe dir",
			files: map[string]bool{
				exe: true, exeDirWintun: true,
				exeBuild: true, exeBuildWintun: true,
				pathMihomo: true, pathWintun: true,
			},
			lookPath:   pathMihomo,
			wantPath:   exe,
			wantWintun: exeDirWintun,
		},
		{
			name: "build bin",
			files: map[string]bool{
				exeBuild: true, exeBuildWintun: true,
				pathMihomo: true, pathWintun: true,
			},
			lookPath:   pathMihomo,
			wantPath:   exeBuild,
			wantWintun: exeBuildWintun,
		},
		{
			name: "PATH fallback",
			files: map[string]bool{
				pathMihomo: true, pathWintun: true,
			},
			lookPath:   pathMihomo,
			wantPath:   pathMihomo,
			wantWintun: pathWintun,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var ran string
			deps := discoverDeps(tc.files, tc.lookPath, "Mihomo Meta v1.19.14 windows/amd64", nil, &ran)
			info, err := Discover(context.Background(), tc.setting, exeDir, deps)
			if err != nil {
				t.Fatalf("Discover: %v", err)
			}
			if info.MihomoPath != tc.wantPath || info.WintunPath != tc.wantWintun || info.MihomoVersion != "1.19.14" {
				t.Fatalf("info = %+v, want path=%s wintun=%s", info, tc.wantPath, tc.wantWintun)
			}
			if ran != tc.wantPath {
				t.Fatalf("version probe ran %q, want %q", ran, tc.wantPath)
			}
		})
	}
}

func TestDiscoverMissingWintun(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "mihomo.exe")
	deps := discoverDeps(map[string]bool{exe: true}, "", "Mihomo Meta v1.19.14", nil, nil)
	_, err := Discover(context.Background(), "", dir, deps)
	if CodeOf(err) != CodeWintunMissing {
		t.Fatalf("err = %v, want %s", err, CodeWintunMissing)
	}
}

func TestDiscoverVersionInvalid(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "mihomo.exe")
	files := map[string]bool{exe: true, filepath.Join(dir, "wintun.dll"): true}
	cases := []struct {
		name string
		out  string
		err  error
	}{
		{name: "no version", out: "Mihomo Meta unknown"},
		{name: "too old", out: "Mihomo Meta v1.18.9"},
		{name: "run error", out: "", err: errors.New("boom")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			deps := discoverDeps(files, "", tc.out, tc.err, nil)
			_, err := Discover(context.Background(), "", dir, deps)
			if CodeOf(err) != CodeMihomoInvalid {
				t.Fatalf("err = %v, want %s", err, CodeMihomoInvalid)
			}
		})
	}
	if v, ok := ParseVersion("Mihomo Meta v1.19.14 windows/amd64"); !ok || v != "1.19.14" {
		t.Fatalf("ParseVersion = %q,%v", v, ok)
	}
	if v, ok := ParseVersion("1.19.33"); !ok || v != "1.19.33" {
		t.Fatalf("ParseVersion = %q,%v", v, ok)
	}
	if _, ok := ParseVersion("no digits here"); ok {
		t.Fatal("ParseVersion accepted text without version")
	}
}

func TestDiscoverMissingMihomo(t *testing.T) {
	dir := t.TempDir()
	deps := discoverDeps(map[string]bool{}, "", "Mihomo Meta v1.19.14", nil, nil)
	_, err := Discover(context.Background(), "", dir, deps)
	if CodeOf(err) != CodeMihomoMissing {
		t.Fatalf("err = %v, want %s", err, CodeMihomoMissing)
	}
}
