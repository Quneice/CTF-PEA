package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/Quneice/CTF-PEA/internal/httpidentity"
)

// 验证码绕过:OCR 后端(外部命令)、验证码包拉图、Cookie 传递。
// 端点注册进 registerFuzzer(fuzzer.go)。

type OcrBackend string

const (
	OcrTesseract OcrBackend = "tesseract"
	OcrDdddocr   OcrBackend = "ddddocr"
)

// ocrRunner 识别执行器(默认外部命令;测试注入 fake)。
var ocrRunner = func(backend OcrBackend, img []byte) (string, error) {
	return realOcrRun(backend, img)
}

// DetectOcrBackends 探测系统可用的 OCR 后端(外部命令存在性)。
func DetectOcrBackends() map[OcrBackend]bool {
	return map[OcrBackend]bool{
		OcrTesseract: execCommandAvailable("tesseract", "--version"),
		OcrDdddocr:   execCommandAvailable("python", "-c", "import ddddocr"),
	}
}

func execCommandAvailable(name string, args ...string) bool {
	cmd := exec.Command(name, args...)
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	return cmd.Run() == nil || isExecNotFound(cmd) == false && cmd.Process != nil
}

func isExecNotFound(cmd *exec.Cmd) bool {
	// exec.Command 惰性查找:Run 返回 Err 时区分「命令不存在」与「命令退出码非 0」
	err := cmd.Err
	return err != nil && (strings.Contains(err.Error(), "executable file not found") || strings.Contains(err.Error(), "cannot find the file"))
}

// realOcrRun 调外部命令识别图片字节。
func realOcrRun(backend OcrBackend, img []byte) (string, error) {
	dir, err := os.MkdirTemp("", "fuzzocr")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	ext := ".png"
	if len(img) > 4 && !bytes.Equal(img[:4], []byte{0x89, 'P', 'N', 'G'}) {
		ext = ".bmp"
	}
	f := filepath.Join(dir, "captcha"+ext)
	if err := os.WriteFile(f, img, 0o644); err != nil {
		return "", err
	}
	var cmd *exec.Cmd
	switch backend {
	case OcrTesseract:
		cmd = exec.Command("tesseract", f, "stdout", "--psm", "7")
	case OcrDdddocr:
		script := fmt.Sprintf("import ddddocr,sys;print(ddddocr.DdddOcr(show_ad=False).classification(open(r'%s','rb').read()),end='')", f)
		cmd = exec.Command("python", "-c", script)
	default:
		return "", fmt.Errorf("未知 OCR 后端: %q", backend)
	}
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("%s 识别失败: %v", backend, err)
	}
	// 去掉识别结果里的空白(验证码通常连续)
	return strings.Join(strings.Fields(strings.TrimSpace(string(out))), ""), nil
}

func ocrRecognizeWithRetry(backend OcrBackend, img []byte) (string, error) {
	text, err := ocrRunner(backend, img)
	if err == nil && text != "" {
		return text, nil
	}
	text, err2 := ocrRunner(backend, img)
	if err2 != nil {
		return "", err2
	}
	if text == "" {
		return "", fmt.Errorf("%s 识别结果为空", backend)
	}
	return text, nil
}

// mergeCookieHeader 把 Set-Cookie(name=value) 合并进既有 Cookie 头;同名覆盖。
func mergeCookieHeader(existing string, setCookies []string) string {
	type kv struct{ k, v string }
	var order []kv
	seen := map[string]bool{}
	apply := func(pair string) {
		pair = strings.TrimSpace(strings.Split(pair, ";")[0])
		i := strings.Index(pair, "=")
		if i <= 0 {
			return
		}
		k := strings.TrimSpace(pair[:i])
		v := strings.TrimSpace(pair[i+1:])
		if seen[k] {
			// 覆盖:移除旧位置,追加到末尾(后赋值在后)
			for idx := range order {
				if order[idx].k == k {
					order = append(order[:idx], order[idx+1:]...)
					break
				}
			}
		}
		order = append(order, kv{k, v})
		seen[k] = true
	}
	if existing != "" {
		for _, part := range strings.Split(existing, ";") {
			if strings.TrimSpace(part) != "" {
				apply(part)
			}
		}
	}
	for _, sc := range setCookies {
		apply(sc)
	}
	parts := make([]string, len(order))
	for i, p := range order {
		parts[i] = p.k + "=" + p.v
	}
	return strings.Join(parts, "; ")
}

// fetchCaptchaPackage 按验证码包拉图:原始字节 + Content-Type + Set-Cookie。
// 目标过 repeaterCheckURL(与登录包同防护)。
func (s *Server) fetchCaptchaPackage(ctx context.Context, raw string) ([]byte, string, []string, error) {
	raw = normalizeFuzzTemplate(raw)
	req, err := http.ReadRequest(bufio.NewReader(bytes.NewReader([]byte(raw))))
	if err != nil {
		return nil, "", nil, fmt.Errorf("验证码包解析失败: %v", err)
	}
	if req.URL == nil || !req.URL.IsAbs() {
		return nil, "", nil, fmt.Errorf("验证码包请求行必须是绝对 URL")
	}
	if err := repeaterCheckURL(req.URL); err != nil {
		return nil, "", nil, err
	}
	in := repeaterSendRequest{
		Method:            &req.Method,
		URL:               req.URL.String(),
		TimeoutMs:         fuzzDefaultTimeout,
		UseRecordingProxy: boolPtr(false),
	}
	client := s.repeaterClient(clampRepeaterTimeout(in.TimeoutMs), in, req.URL)
	defer client.CloseIdleConnections()
	ctx, cancel := context.WithTimeout(ctx, time.Duration(clampRepeaterTimeout(in.TimeoutMs))*time.Millisecond)
	defer cancel()
	var body io.Reader
	if req.Body != nil {
		data, rerr := io.ReadAll(io.LimitReader(req.Body, repeaterMaxBody))
		if rerr == nil && len(data) > 0 && !strings.EqualFold(req.Method, http.MethodHead) {
			body = bytes.NewReader(data)
		}
	}
	hr, err := http.NewRequestWithContext(ctx, req.Method, req.URL.String(), body)
	if err != nil {
		return nil, "", nil, err
	}
	for k, vs := range req.Header {
		for _, v := range vs {
			hr.Header.Add(k, v)
		}
	}
	if req.Host != "" {
		hr.Host = req.Host
	}
	httpidentity.Apply(hr)
	resp, err := client.Do(hr)
	if err != nil {
		return nil, "", nil, err
	}
	defer resp.Body.Close()
	img, err := io.ReadAll(io.LimitReader(resp.Body, repeaterMaxBody+1))
	if err != nil && len(img) == 0 {
		return nil, "", nil, err
	}
	return img, resp.Header.Get("Content-Type"), resp.Header.Values("Set-Cookie"), nil
}

func boolPtr(v bool) *bool { return &v }

// 端点 ---------------------------------------------------------------

func (s *Server) ocrBackendsEndpoint(w http.ResponseWriter, _ *http.Request) {
	backends := DetectOcrBackends()
	writeJSON(w, http.StatusOK, map[string]bool{
		"tesseract": backends[OcrTesseract],
		"ddddocr":   backends[OcrDdddocr],
	})
}

type captchaFetchRequest struct {
	CaptchaRaw string `json:"captcha_raw"`
}

func (s *Server) fetchCaptchaEndpoint(w http.ResponseWriter, r *http.Request) {
	var in captchaFetchRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, fuzzCreateMaxSum))
	if err := dec.Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体无效")
		return
	}
	img, ct, cookies, err := s.fetchCaptchaPackage(r.Context(), in.CaptchaRaw)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"image_base64": base64.StdEncoding.EncodeToString(img),
		"content_type": ct,
		"cookies":      strings.Join(cookies, "; "),
	})
}

type captchaOcrRequest struct {
	ImageBase64 string     `json:"image_base64"`
	Backend     OcrBackend `json:"backend"`
}

func (s *Server) captchaOcrEndpoint(w http.ResponseWriter, r *http.Request) {
	var in captchaOcrRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, fuzzCreateMaxSum))
	if err := dec.Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体无效")
		return
	}
	img, err := base64.StdEncoding.DecodeString(in.ImageBase64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "image_base64 无效")
		return
	}
	text, err := ocrRunner(in.Backend, img)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"text": text})
}
