package server

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/Quneice/CTF-PEA/traffic"
)

// trafficStatsResp is GET /api/traffic/stats: the list endpoint's status header
// (enabled/proxy) plus the aggregate fields at the top level.
type trafficStatsResp struct {
	Enabled bool   `json:"enabled"`
	Proxy   string `json:"proxy"`
	traffic.Stats
}

// getTrafficStats serves the traffic statistics view. It accepts the same
// filters and task scope as GET /api/traffic, so the aggregate can never
// disagree with the list the user is looking at.
func (s *Server) getTrafficStats(w http.ResponseWriter, r *http.Request) {
	tr := s.m.Traffic()
	if tr == nil {
		writeJSON(w, http.StatusOK, trafficStatsResp{Stats: traffic.ZeroStats()})
		return
	}
	q := r.URL.Query()
	var taskHosts []string
	taskScoped := false
	if rawTaskID := strings.TrimSpace(q.Get("task_id")); rawTaskID != "" {
		taskScoped = true
		taskID, err := strconv.ParseInt(rawTaskID, 10, 64)
		if err != nil || taskID <= 0 || s.m.ResolveTask(rawTaskID) == nil {
			writeErr(w, http.StatusNotFound, "task not found")
			return
		}
		taskHosts, err = s.m.Assets().HostsByTaskWithSources(taskID)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	resp := trafficStatsResp{
		Enabled: s.m.TrafficEnabled(),
		Proxy:   s.m.ProxyAddr(),
		Stats:   traffic.ZeroStats(),
	}
	if taskScoped && len(taskHosts) == 0 {
		writeJSON(w, http.StatusOK, resp)
		return
	}
	stats, err := tr.Stats(traffic.PageQuery{
		Hosts:   taskHosts,
		Host:    q.Get("host"),
		Method:  q.Get("method"),
		Query:   q.Get("q"),
		Body:    q.Get("body"),
		Path:    q.Get("path"),
		Status:  q.Get("status"),
		RespMin: int64(atoiDefault(q.Get("resp_min"), -1)),
		RespMax: int64(atoiDefault(q.Get("resp_max"), -1)),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	resp.Stats = stats
	writeJSON(w, http.StatusOK, resp)
}
