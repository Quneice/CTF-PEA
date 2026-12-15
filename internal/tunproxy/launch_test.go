package tunproxy

import (
	"errors"
	"runtime"
	"strings"
	"syscall"
	"testing"
)

func TestClassifyLaunchError(t *testing.T) {
	if err := ClassifyLaunchError(nil); err != nil {
		t.Fatalf("nil err = %v", err)
	}
	if code := CodeOf(ClassifyLaunchError(errors.New("The operation was canceled by the user."))); code != CodeElevationCancelled {
		t.Fatalf("canceled string code = %q", code)
	}
	if code := CodeOf(ClassifyLaunchError(syscall.Errno(1223))); code != CodeElevationCancelled {
		t.Fatalf("1223 code = %q", code)
	}
	if code := CodeOf(ClassifyLaunchError(errors.New("boom"))); code != CodeHelperFailed {
		t.Fatalf("other code = %q", code)
	}
}

func TestLaunchElevatedUnsupportedOnNonWindows(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("windows supports LaunchElevated")
	}
	if code := CodeOf(LaunchElevated("C:/x.exe", []string{"--tun-helper", "a b"})); code != CodeUnsupportedPlatform {
		t.Fatalf("LaunchElevated code = %q", code)
	}
}

func TestBuildElevatedArgsQuotesSpaces(t *testing.T) {
	got := buildElevatedArgs([]string{"--tun-helper", `C:\Users\HP\AppData\Roaming\CTF PENTEST\tun\helper-request.json`})
	if !strings.Contains(got, `"C:\Users\HP\AppData\Roaming\CTF PENTEST\tun\helper-request.json"`) {
		t.Fatalf("args not quoted: %q", got)
	}
	if got := buildElevatedArgs([]string{"--tun-helper", "/tmp/a b"}); got != `--tun-helper "/tmp/a b"` {
		t.Fatalf("args = %q", got)
	}
}
