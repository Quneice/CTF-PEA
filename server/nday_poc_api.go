package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	ndaylib "github.com/Quneice/CTF-PEA/nday"
)

func (s *Server) ndayListPocs(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	q := r.URL.Query()
	docID, _ := strconv.ParseInt(q.Get("doc_id"), 10, 64)
	pocs, err := st.ListPocs(ndaylib.PocFilter{
		DocID: docID, CVE: q.Get("cve"), Product: q.Get("product"), Status: q.Get("status"),
		Category: q.Get("category"), Vendor: q.Get("vendor"), Language: q.Get("language"),
		Page: atoiDefault(q.Get("page"), 1), PageSize: atoiDefault(q.Get("page_size"), 20),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": pocs})
}

func (s *Server) ndayGetPoc(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "无效的 POC id")
		return
	}
	poc, err := st.GetPoc(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, poc)
}

func (s *Server) ndayUpdatePoc(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "无效的 POC id")
		return
	}
	existing, err := st.GetPoc(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	var req struct {
		Name   string `json:"name"`
		Code   string `json:"code"`
		Status string `json:"status"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "无效的请求体")
		return
	}
	if strings.TrimSpace(req.Code) == "" {
		req.Code = existing.Code
	}
	if strings.TrimSpace(req.Name) == "" {
		req.Name = existing.Name
	}
	if strings.TrimSpace(req.Status) == "" {
		req.Status = existing.Status
	}
	v := validatePocCode(existing.Language, req.Code)
	poc, err := st.UpdatePoc(id, req.Name, req.Code, req.Status, v)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, poc)
}

func (s *Server) ndayDeletePoc(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "无效的 POC id")
		return
	}
	if err := st.DeletePoc(id); err != nil {
		if errors.Is(err, ndaylib.ErrPocNotFound) {
			writeErr(w, http.StatusNotFound, "POC 不存在")
			return
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) ndayExportPocs(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	var req struct {
		Dest string `json:"dest"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "无效的请求体")
		return
	}
	result, err := st.ExportPocs(req.Dest)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) ndayValidatePoc(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "无效的 POC id")
		return
	}
	poc, err := st.GetPoc(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "POC 不存在")
		return
	}
	writeJSON(w, http.StatusOK, validatePocCode(poc.Language, poc.Code))
}

func validatePocCode(language, code string) ndaylib.ValidationResult {
	if language == ndaylib.PocLanguageNuclei {
		return ndaylib.ValidateNucleiYAML(code)
	}
	return ndaylib.StaticValidate(code)
}
