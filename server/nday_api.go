package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	ndaylib "github.com/Quneice/CTF-PEA/nday"
)

func (s *Server) ndayUnavailable(w http.ResponseWriter) bool {
	if s.ndayStore() == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return true
	}
	return false
}

func (s *Server) ndayGetSettings(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.ndayStatusSnapshot())
}

func (s *Server) ndaySaveSettings(w http.ResponseWriter, r *http.Request) {
	if s.m == nil || s.m.pg == nil {
		writeErr(w, http.StatusInternalServerError, "数据库不可用")
		return
	}
	if s.ndayUnavailable(w) {
		return
	}
	var req struct {
		Root       *string `json:"root"`
		NucleiPath *string `json:"nuclei_path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "无效的请求体")
		return
	}
	root := ""
	if req.Root != nil {
		root = strings.TrimSpace(*req.Root)
		if root != "" {
			fi, err := os.Stat(root)
			if err != nil || !fi.IsDir() {
				writeErr(w, http.StatusBadRequest, "根目录不存在或不是目录")
				return
			}
		}
		if err := s.m.pg.SetSetting("nday.root", root); err != nil {
			writeErr(w, http.StatusInternalServerError, "保存根目录失败: "+err.Error())
			return
		}
	}
	if req.NucleiPath != nil {
		nucleiPath := strings.TrimSpace(*req.NucleiPath)
		if nucleiPath != "" {
			fi, err := os.Stat(nucleiPath)
			if err != nil || fi.IsDir() {
				writeErr(w, http.StatusBadRequest, "Nuclei 可执行文件不存在")
				return
			}
		}
		if err := s.m.pg.SetSetting("nday.nuclei", nucleiPath); err != nil {
			writeErr(w, http.StatusInternalServerError, "保存 Nuclei 路径失败: "+err.Error())
			return
		}
		s.invalidateNucleiCache()
	}
	if req.Root != nil {
		s.ndayMu.Lock()
		s.ndayRoot = root
		s.ndayMu.Unlock()
		if root != "" {
			s.startNdayBuild(root)
		}
	}
	writeJSON(w, http.StatusOK, s.ndayStatusSnapshot())
}

func (s *Server) ndayGetStatus(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.ndayStatusSnapshot())
}

func (s *Server) ndayReindex(w http.ResponseWriter, _ *http.Request) {
	if s.ndayUnavailable(w) {
		return
	}
	root := s.ndayRootPath()
	if root == "" {
		writeErr(w, http.StatusBadRequest, "请先设置 Nday 库根目录")
		return
	}
	started := s.startNdayBuild(root)
	writeJSON(w, http.StatusAccepted, map[string]any{"started": started})
}

func (s *Server) ndayFacets(w http.ResponseWriter, _ *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	facets, err := st.Facets()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "分类聚合失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, facets)
}

func (s *Server) ndaySearch(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	q := r.URL.Query()
	res, err := st.Search(ndaylib.SearchQuery{
		Q: q.Get("q"), Category: q.Get("category"), Vendor: q.Get("vendor"),
		Source: q.Get("source"), CVE: q.Get("cve"), Tag: q.Get("tag"),
		Page: atoiDefault(q.Get("page"), 1), PageSize: atoiDefault(q.Get("page_size"), 20),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "搜索失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) ndayGetDoc(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "无效的文档 id")
		return
	}
	doc, err := st.GetDoc(id)
	if errors.Is(err, ndaylib.ErrDocNotFound) {
		writeErr(w, http.StatusNotFound, "文档不存在")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, doc)
}

var ndayImageExt = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true, ".bmp": true,
}

func (s *Server) ndayGetAsset(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "无效的文档 id")
		return
	}
	doc, err := st.GetDoc(id)
	if errors.Is(err, ndaylib.ErrDocNotFound) {
		writeErr(w, http.StatusNotFound, "文档不存在")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	rel := strings.TrimSpace(r.URL.Query().Get("rel"))
	if rel == "" {
		writeErr(w, http.StatusBadRequest, "缺少 rel 参数")
		return
	}
	abs, err := resolveNdayAsset(s.ndayRootPath(), doc.RelPath, rel)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !ndayImageExt[strings.ToLower(filepath.Ext(abs))] {
		writeErr(w, http.StatusUnsupportedMediaType, "只允许读取图片资源")
		return
	}
	f, err := os.Open(abs)
	if err != nil {
		writeErr(w, http.StatusNotFound, "资源不存在")
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.IsDir() {
		writeErr(w, http.StatusNotFound, "资源不存在")
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=300")
	if ct := mime.TypeByExtension(strings.ToLower(filepath.Ext(abs))); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	http.ServeContent(w, r, filepath.Base(abs), fi.ModTime(), f)
}

// resolveNdayAsset confines rel to the library root and resolves symlinks before
// the final check, so a link inside the library cannot expose an outside file.
func resolveNdayAsset(root, docRel, rel string) (string, error) {
	root = strings.TrimSpace(root)
	if root == "" {
		return "", fmt.Errorf("未设置 Nday 库根目录")
	}
	if filepath.IsAbs(rel) {
		return "", fmt.Errorf("不允许绝对路径")
	}
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	docAbs := filepath.Join(rootAbs, filepath.FromSlash(docRel))
	abs := filepath.Clean(filepath.Join(filepath.Dir(docAbs), filepath.FromSlash(rel)))
	relToRoot, err := filepath.Rel(rootAbs, abs)
	if err != nil || relToRoot == ".." || strings.HasPrefix(relToRoot, ".."+string(filepath.Separator)) || filepath.IsAbs(relToRoot) {
		return "", fmt.Errorf("路径超出 Nday 库根目录")
	}
	realRoot, err := filepath.EvalSymlinks(rootAbs)
	if err != nil {
		return "", fmt.Errorf("Nday 库根目录不可访问")
	}
	realAbs, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", fmt.Errorf("资源不存在")
	}
	realRel, err := filepath.Rel(realRoot, realAbs)
	if err != nil || realRel == ".." || strings.HasPrefix(realRel, ".."+string(filepath.Separator)) || filepath.IsAbs(realRel) {
		return "", fmt.Errorf("路径超出 Nday 库根目录")
	}
	return realAbs, nil
}
