package server

import (
	"errors"
	"net/http"

	"github.com/Quneice/CTF-PEA/db"
)

func assetPathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, ok := pathInt(r, "id")
	if !ok || id <= 0 {
		writeErr(w, http.StatusBadRequest, "非法资产 id")
		return 0, false
	}
	return id, true
}

// getAsset360 GET /api/assets/{id}/360 — root + detail + status + categories +
// DNS/TLS + access paths + privileges/footholds + intel + timeline + relations.
func (s *Server) getAsset360(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := assetPathID(w, r)
	if !ok {
		return
	}
	got, err := as.GetAsset360(id)
	if err != nil {
		if errors.Is(err, db.ErrAssetNotFound) {
			writeErr(w, http.StatusNotFound, "资产不存在")
			return
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, got)
}
