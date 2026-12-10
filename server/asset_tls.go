package server

import "net/http"

// listAssetTLS GET /api/assets/{id}/tls — certificates linked to the asset.
func (s *Server) listAssetTLS(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := assetPathID(w, r)
	if !ok {
		return
	}
	certs, err := as.ListAssetTLS(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, certs)
}
