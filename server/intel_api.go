// intel_api.go —— 敏感信息中心 REST API。
package server

import (
	"log"
	"net/http"
	"strings"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/intel"
)

func (s *Server) listIntelItems(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	q := r.URL.Query()
	f := db.AssetOpsFilter{
		CompanyID: parseInt64(q.Get("company_id")),
		TaskID:    parseInt64(q.Get("task_id")),
		AssetID:   parseInt64(q.Get("asset_id")),
		Status:    strings.TrimSpace(q.Get("status")),
		Query:     strings.TrimSpace(q.Get("q")),
		Limit:     atoiDefault(q.Get("limit"), 50),
		Offset:    atoiDefault(q.Get("offset"), 0),
	}
	if typ := strings.TrimSpace(q.Get("intel_type")); typ != "" && typ != "all" {
		if intel.ValidType(typ) {
			f.IntelType = intel.NormalizeType(typ)
		} else {
			f.IntelType = typ // 未知类型保持原样 → 空结果，而不是落到 other
		}
	}
	items, err := as.ListAssetOpsRows("intel_items", f)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	counts, err := as.IntelTypeCounts(f)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	total := 0
	if f.IntelType != "" {
		// counts 跨类型统计（不含类型过滤）；选中类型时总数取该类型计数。
		total = counts[f.IntelType]
	} else {
		for _, n := range counts {
			total += n
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":  items,
		"total":  total,
		"counts": counts,
	})
}

func (s *Server) patchIntelItem(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := pathInt(r, "id")
	if !ok || id <= 0 {
		writeErr(w, http.StatusBadRequest, "非法情报 id")
		return
	}
	var req struct {
		Status string `json:"status"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := as.UpdateAssetIntelItemStatus(id, req.Status); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) getIntelScanState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled": s.intelScanEnabled(),
		"cursor":  s.intelScanCursor(),
	})
}

func (s *Server) putIntelScanState(w http.ResponseWriter, r *http.Request) {
	if s.m == nil || s.m.pg == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	var req struct {
		Enabled *bool `json:"enabled"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if req.Enabled == nil {
		writeErr(w, http.StatusBadRequest, "enabled 必填")
		return
	}
	value := "false"
	if *req.Enabled {
		value = "true"
	}
	if err := s.m.pg.SetSetting(settingIntelScanEnabled, value); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "enabled": *req.Enabled})
}

func (s *Server) rescanIntel(w http.ResponseWriter, r *http.Request) {
	// 与正在运行的扫描互斥：等它写完游标后再归零，避免回扫请求被覆盖。
	s.intelScanMu.Lock()
	err := s.setIntelScanCursor(0)
	s.intelScanMu.Unlock()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	go func() {
		if err := s.intelScanOnce(); err != nil {
			log.Printf("[intel-scan] 手动回扫失败: %v", err)
		}
	}()
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true})
}

func parseInt64(raw string) int64 {
	var n int64
	for _, c := range strings.TrimSpace(raw) {
		if c < '0' || c > '9' {
			return 0
		}
		n = n*10 + int64(c-'0')
	}
	return n
}
