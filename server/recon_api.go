// recon_api.go —— 侦察工作台 REST（主库直读，不依赖 sidecar 在线）。
package server

import (
	"net/http"
	"strconv"

	"github.com/Quneice/CTF-PEA/db"
)

// reconStore 返回 recon store；未启用时写 503 并返回 nil（与 taskScopeAdd 同款守卫）。
func (s *Server) reconStore(w http.ResponseWriter) *db.ReconStore {
	if s.m == nil {
		writeErr(w, http.StatusServiceUnavailable, "asset store 未启用")
		return nil
	}
	as := s.m.Assets()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "asset store 未启用")
		return nil
	}
	return as.Recon()
}

// reconTargets 目标视图聚合列表（最近使用在前）。
func (s *Server) reconTargets(w http.ResponseWriter, _ *http.Request) {
	rs := s.reconStore(w)
	if rs == nil {
		return
	}
	targets, err := rs.DistinctTargets()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if targets == nil {
		targets = []db.ReconTarget{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"targets": targets})
}

// reconRecords 记录列表，支持 target / tool_id / limit 过滤。
func (s *Server) reconRecords(w http.ResponseWriter, r *http.Request) {
	rs := s.reconStore(w)
	if rs == nil {
		return
	}
	limit := 0
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			limit = n
		}
	}
	records, err := rs.List(r.URL.Query().Get("target"), r.URL.Query().Get("tool_id"), limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if records == nil {
		records = []db.ReconRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"records": records})
}

// reconRecordDelete 按 job_id 删除一条记录；未知 job 返回 404。
func (s *Server) reconRecordDelete(w http.ResponseWriter, r *http.Request) {
	rs := s.reconStore(w)
	if rs == nil {
		return
	}
	jobID := r.PathValue("job_id")
	exists, err := rs.HasJobID(jobID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !exists {
		writeErr(w, http.StatusNotFound, "记录不存在: "+jobID)
		return
	}
	if err := rs.Delete(jobID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}
