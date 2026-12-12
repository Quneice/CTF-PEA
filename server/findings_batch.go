package server

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/Quneice/CTF-PEA/db"
)

// findingIDs resolves the current filter to the full id list. The findings page
// uses it for「全选筛选结果」so selection is materialized and batch edits only
// touch exactly what was counted in the confirmation dialog.
func (s *Server) findingIDs(w http.ResponseWriter, r *http.Request) {
	if s.m == nil || s.m.pg == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	ids, err := s.m.pg.ListFindingIDs(findingFilterFromQuery(r.URL.Query()))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ids": ids})
}

// batchPatchFindings applies triage status and/or severity to either an explicit
// id list or the whole current filter result. The filter comes from the same
// query parameters as the list endpoint (severity/status/vulnclass/task_id/q/
// from/to/asset_scope), so the batch scope is exactly what the user sees.
func (s *Server) batchPatchFindings(w http.ResponseWriter, r *http.Request) {
	if s.m == nil || s.m.pg == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	var body struct {
		IDs      []int64 `json:"ids"`
		All      bool    `json:"all"`
		Status   *string `json:"status"`
		Severity *string `json:"severity"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, 400, "bad json: "+err.Error())
		return
	}
	status, severity := "", ""
	if body.Status != nil {
		status = strings.TrimSpace(*body.Status)
		if !db.ValidFindingStatus(status) {
			writeErr(w, 400, "bad status: "+status)
			return
		}
	}
	if body.Severity != nil {
		severity = strings.TrimSpace(*body.Severity)
		if !db.ValidSeverity(severity) {
			writeErr(w, 400, "bad severity: "+severity)
			return
		}
	}
	if status == "" && severity == "" {
		writeErr(w, 400, "nothing to update: provide status/severity")
		return
	}
	ids := body.IDs
	if len(ids) == 0 {
		if !body.All {
			writeErr(w, 400, "provide ids or all=true")
			return
		}
		resolved, err := s.m.pg.ListFindingIDs(findingFilterFromQuery(r.URL.Query()))
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		ids = resolved
	}
	updated, err := s.m.pg.BatchUpdateFindings(r.Context(), ids, status, severity)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"updated": updated, "matched": len(ids)})
}
