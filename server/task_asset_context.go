package server

import (
	"errors"
	"net/http"

	"github.com/Quneice/CTF-PEA/db"
)

// getTaskAssetContext GET /api/tasks/{id}/asset-context.
func (s *Server) getTaskAssetContext(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	taskID, ok := pathInt(r, "id")
	if !ok || taskID <= 0 {
		writeErr(w, http.StatusBadRequest, "非法任务 id")
		return
	}
	items, err := as.ListTaskAssetContext(taskID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

// patchTaskAssetContext PATCH /api/tasks/{id}/asset-context.
func (s *Server) patchTaskAssetContext(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	taskID, ok := pathInt(r, "id")
	if !ok || taskID <= 0 {
		writeErr(w, http.StatusBadRequest, "非法任务 id")
		return
	}
	var req struct {
		AssetID         int64   `json:"asset_id"`
		NetworkPosition *string `json:"network_position"`
		AccessPathID    *int64  `json:"access_path_id"`
		EngagementState *string `json:"engagement_state"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if req.AssetID <= 0 {
		writeErr(w, http.StatusBadRequest, "asset_id required")
		return
	}
	err := as.UpdateTaskAssetContext(taskID, req.AssetID, db.TaskAssetContextPatch{
		NetworkPosition: req.NetworkPosition,
		AccessPathID:    req.AccessPathID,
		EngagementState: req.EngagementState,
	})
	if err != nil {
		if errors.Is(err, db.ErrTaskAssetLinkNotFound) {
			writeErr(w, http.StatusNotFound, "任务未关联该资产")
			return
		}
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	items, err := as.ListTaskAssetContext(taskID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}
