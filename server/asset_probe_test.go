package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

func TestProbeAssetHTTPAlive(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	got := probeAsset(context.Background(), &db.Asset{Type: "service", ServiceType: "http", URL: srv.URL})
	if got.Status != "alive" || got.Method != "http" || got.StatusCode != http.StatusNoContent {
		t.Fatalf("probe = %+v", got)
	}
}

func TestProbeAssetHTTPOffline(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	url := srv.URL
	srv.Close() // guaranteed closed port
	got := probeAsset(context.Background(), &db.Asset{Type: "service", ServiceType: "http", URL: url})
	if got.Status != "offline" || got.Error == "" {
		t.Fatalf("probe = %+v", got)
	}
}

func TestProbeAssetTCPAlive(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			_ = conn.Close()
		}
	}()
	port := ln.Addr().(*net.TCPAddr).Port
	got := probeAsset(context.Background(), &db.Asset{Type: "service", ServiceType: "other", IP: "127.0.0.1", Port: &port})
	if got.Status != "alive" || got.Method != "tcp" {
		t.Fatalf("probe = %+v", got)
	}
}

func TestProbeAssetIPUsesOpenPorts(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			_ = conn.Close()
		}
	}()
	port := ln.Addr().(*net.TCPAddr).Port
	a := &db.Asset{
		Type: "ip", IP: "127.0.0.1",
		OpenPorts: []map[string]any{{"port": float64(port)}},
	}
	got := probeAsset(context.Background(), a)
	if got.Status != "alive" || got.Method != "tcp" {
		t.Fatalf("probe = %+v", got)
	}
}

func TestProbeAssetWithoutTargetIsOffline(t *testing.T) {
	got := probeAsset(context.Background(), &db.Asset{Type: "service"})
	if got.Status != "offline" || got.Error == "" {
		t.Fatalf("probe = %+v", got)
	}
}

func TestAssetProbeJobEndpoint(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	s.ctx = context.Background()
	as := d.Assets()
	aliveSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer aliveSrv.Close()
	offlineSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	offlineURL := offlineSrv.URL
	offlineSrv.Close()
	aliveID, err := as.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: aliveSrv.URL})
	if err != nil {
		t.Fatal(err)
	}
	offlineID, err := as.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: offlineURL})
	if err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/assets/probe", s.startAssetProbe)
	mux.HandleFunc("GET /api/assets/probe", s.getAssetProbe)
	body, _ := json.Marshal(map[string]any{"ids": []int64{aliveID, offlineID}})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/assets/probe", bytes.NewReader(body)))
	if rec.Code != http.StatusAccepted {
		t.Fatalf("start status = %d body=%s", rec.Code, rec.Body.String())
	}
	var started struct {
		Job assetProbeSnapshot `json:"job"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &started); err != nil {
		t.Fatal(err)
	}
	if started.Job.Total != 2 {
		t.Fatalf("job total = %d", started.Job.Total)
	}

	deadline := time.Now().Add(10 * time.Second)
	var final assetProbeSnapshot
	for time.Now().Before(deadline) {
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/assets/probe", nil))
		var got struct {
			Job assetProbeSnapshot `json:"job"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		final = got.Job
		if final.State != "running" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if final.State != "done" || final.Done != 2 || final.Alive != 1 || final.Offline != 1 {
		t.Fatalf("final job = %+v", final)
	}
	assets, err := as.GetByIDs([]int64{aliveID, offlineID})
	if err != nil {
		t.Fatal(err)
	}
	status := map[int64]string{}
	for _, a := range assets {
		status[a.ID] = a.AssetStatus
	}
	if status[aliveID] != "alive" || status[offlineID] != "offline" {
		t.Fatalf("asset status = %#v", status)
	}
}

func TestAssetProbeDSLScopeOnlyProbesMatches(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	s.ctx = context.Background()
	as := d.Assets()
	aliveSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer aliveSrv.Close()
	matchedID, err := as.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: aliveSrv.URL})
	if err != nil {
		t.Fatal(err)
	}
	otherID, err := as.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: "http://127.0.0.1:1"})
	if err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/assets/probe", s.startAssetProbe)
	mux.HandleFunc("GET /api/assets/probe", s.getAssetProbe)
	body, _ := json.Marshal(map[string]any{"type": "service", "dsl": "id==" + strconv.FormatInt(matchedID, 10)})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/assets/probe", bytes.NewReader(body)))
	if rec.Code != http.StatusAccepted {
		t.Fatalf("start status = %d body=%s", rec.Code, rec.Body.String())
	}
	deadline := time.Now().Add(10 * time.Second)
	var final assetProbeSnapshot
	for time.Now().Before(deadline) {
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/assets/probe", nil))
		var got struct {
			Job assetProbeSnapshot `json:"job"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		final = got.Job
		if final.State != "running" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if final.State != "done" || final.Total != 1 || final.Done != 1 || final.Alive != 1 {
		t.Fatalf("final job = %+v", final)
	}
	assets, err := as.GetByIDs([]int64{matchedID, otherID})
	if err != nil {
		t.Fatal(err)
	}
	status := map[int64]string{}
	for _, a := range assets {
		status[a.ID] = a.AssetStatus
	}
	if status[matchedID] != "alive" {
		t.Fatalf("matched asset status = %q, want alive", status[matchedID])
	}
	if status[otherID] != "" {
		t.Fatalf("out-of-scope asset was probed: status = %q", status[otherID])
	}
}

func TestProbeSourceHasNoCap(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	_ = s
	ids := make([]int64, 2501)
	for i := range ids {
		ids[i] = int64(i + 1)
	}
	src, total, err := newProbeSource(d.Assets(), assetProbeRequest{IDs: ids})
	if err != nil {
		t.Fatal(err)
	}
	if total != len(ids) {
		t.Fatalf("total = %d, want %d", total, len(ids))
	}
	first, err := src.page(0)
	if err != nil {
		t.Fatal(err)
	}
	third, err := src.page(2000)
	if err != nil {
		t.Fatal(err)
	}
	// Missing assets produce empty pages, but the source still exposes the full
	// requested range: no 2000/10000 cap and no truncation flag.
	if len(first) != 0 || len(third) != 0 {
		t.Fatalf("unexpected assets: first=%d third=%d", len(first), len(third))
	}
	// A hole at the start must not terminate an ID scan early.
	next, done := src.nextOffset(0, 0)
	if next != 1000 || done {
		t.Fatalf("nextOffset(0,0) = %d,%v", next, done)
	}
	if next, done = src.nextOffset(2000, 0); next != 3000 || !done {
		t.Fatalf("nextOffset(2000,0) = %d,%v", next, done)
	}
}

func TestAssetProbeWritesStatus(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	s.ctx = context.Background()
	as := d.Assets()

	id, err := as.UpsertIP(db.UpsertIPReq{IP: "10.99.0.7"})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	at := time.Now().UTC().Format(time.RFC3339)
	if err := as.RecordAssetProbe(id, db.AssetProbeInfo{
		Status: "alive", Target: "10.99.0.7:22", Method: "tcp", LatencyMS: 7, At: at,
	}); err != nil {
		t.Fatalf("record alive probe: %v", err)
	}

	var online string
	if err := d.QueryRow(`SELECT online_status FROM asset_status WHERE asset_id = ?1`, id).Scan(&online); err != nil {
		t.Fatalf("load asset_status: %v", err)
	}
	if online != "online" {
		t.Fatalf("asset_status.online_status = %q, want online", online)
	}
	if err := d.QueryRow(`SELECT online_status FROM assets WHERE id = ?1`, id).Scan(&online); err != nil {
		t.Fatalf("load projection: %v", err)
	}
	if online != "online" {
		t.Fatalf("assets.online_status = %q, want online", online)
	}
	var events int
	if err := d.QueryRow(`SELECT count(*) FROM asset_status_events WHERE asset_id = ?1 AND event_type = 'status_changed'`, id).Scan(&events); err != nil {
		t.Fatalf("count status events: %v", err)
	}
	if events != 1 {
		t.Fatalf("status events = %d, want 1", events)
	}

	if err := as.RecordAssetProbe(id, db.AssetProbeInfo{
		Status: "offline", Target: "10.99.0.7:22", Method: "tcp", Error: "connection refused", At: at,
	}); err != nil {
		t.Fatalf("record offline probe: %v", err)
	}
	if err := d.QueryRow(`SELECT online_status FROM asset_status WHERE asset_id = ?1`, id).Scan(&online); err != nil {
		t.Fatalf("load offline status: %v", err)
	}
	if online != "offline" {
		t.Fatalf("asset_status.online_status after offline probe = %q", online)
	}
	if err := d.QueryRow(`SELECT count(*) FROM asset_status_events WHERE asset_id = ?1 AND event_type = 'status_changed'`, id).Scan(&events); err != nil {
		t.Fatalf("count status events after offline: %v", err)
	}
	if events != 2 {
		t.Fatalf("status events after offline = %d, want 2", events)
	}

	// The legacy probe payload stays in extra.probe for existing consumers.
	var extra string
	if err := d.QueryRow(`SELECT COALESCE(CAST(extra AS TEXT),'') FROM assets WHERE id = ?1`, id).Scan(&extra); err != nil {
		t.Fatalf("load extra: %v", err)
	}
	if !bytes.Contains([]byte(extra), []byte(`"probe"`)) {
		t.Fatalf("extra.probe was not preserved: %s", extra)
	}
}
