package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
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
