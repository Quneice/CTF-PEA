package server

import "net/http"

// listAssetDNS GET /api/assets/{id}/dns — current DNS observations.
func (s *Server) listAssetDNS(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := assetPathID(w, r)
	if !ok {
		return
	}
	records, err := as.ListAssetDNS(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, records)
}
