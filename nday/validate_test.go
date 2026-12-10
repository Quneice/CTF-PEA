package nday

import (
	"strings"
	"testing"
)

const validPocFixture = `#!/usr/bin/env python3
import argparse
import json

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True)
    ap.add_argument("--proxy", default="")
    ap.add_argument("--timeout", type=int, default=10)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    print(json.dumps({"vulnerable": False, "evidence": "not triggered", "request": args.target}))

if __name__ == "__main__":
    main()
`

func TestStaticValidateAcceptsContract(t *testing.T) {
	got := StaticValidate(validPocFixture)
	if !got.OK || len(got.Errors) != 0 {
		t.Fatalf("valid fixture rejected: %+v", got)
	}
}

func TestStaticValidateRejectsForbiddenCalls(t *testing.T) {
	cases := []struct{ name, needle, code string }{
		{"subprocess", "subprocess", "import subprocess\n" + validPocFixture},
		{"os.system", "os.system", "import os\nos.system('id')\n" + validPocFixture},
		{"eval", "eval", "eval('1')\n" + validPocFixture},
		{"requests", "requests", "import requests\n" + validPocFixture},
		{"socket", "socket", "import socket\n" + validPocFixture},
		{"file write", "文件写入", "open('x','w')\n" + validPocFixture},
		{"hardcoded url", "硬编码", validPocFixture + "\n# https://evil.example.com\n"},
		{"hardcoded ip", "硬编码", validPocFixture + "\n# 10.0.0.5\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := StaticValidate(tc.code)
			if got.OK {
				t.Fatalf("forbidden code accepted: %s", tc.name)
			}
			if !containsAny(got.Errors, tc.needle) {
				t.Fatalf("errors = %v, want mention %q", got.Errors, tc.needle)
			}
		})
	}
}

func TestStaticValidateRejectsMissingContract(t *testing.T) {
	cases := []struct{ name, code string }{
		{"no target", strings.ReplaceAll(validPocFixture, "--target", "--url")},
		{"no proxy", strings.ReplaceAll(validPocFixture, "--proxy", "--p")},
		{"no json flag", strings.ReplaceAll(validPocFixture, "--json", "--j")},
		{"no vulnerable key", strings.ReplaceAll(validPocFixture, `"vulnerable"`, `"vuln"`)},
		{"no evidence key", strings.ReplaceAll(validPocFixture, `"evidence"`, `"ev"`)},
		{"no argparse", strings.ReplaceAll(validPocFixture, "argparse", "sys.argv")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := StaticValidate(tc.code)
			if got.OK {
				t.Fatalf("missing contract accepted: %s", tc.name)
			}
		})
	}
}

func TestStaticValidateRejectsOversize(t *testing.T) {
	if got := StaticValidate(validPocFixture + strings.Repeat("#", 65*1024)); got.OK {
		t.Fatal("oversize code accepted")
	}
	lines := validPocFixture + strings.Repeat("\n# x", 1600)
	if got := StaticValidate(lines); got.OK {
		t.Fatal("too many lines accepted")
	}
}

func containsAny(items []string, needle string) bool {
	for _, item := range items {
		if strings.Contains(item, needle) {
			return true
		}
	}
	return false
}
