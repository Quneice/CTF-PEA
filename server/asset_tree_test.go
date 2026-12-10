package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func TestAssetTreeEndpoint(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	as := d.Assets()
	ipID, err := as.UpsertIP(db.UpsertIPReq{IP: "10.9.0.5"})
	if err != nil {
		t.Fatal(err)
	}
	svcID, err := as.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: "https://api.example.com:9443", IP: "10.9.0.5"})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/assets/tree", s.assetTree)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/assets/tree?type=ip", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var body db.AssetTree
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	parents := map[int64]string{}
	ids := map[int64]bool{}
	for _, n := range body.Nodes {
		ids[n.AssetID] = true
		parents[n.AssetID] = n.Parent
	}
	if !ids[ipID] || !ids[svcID] {
		t.Fatalf("tree missing ip/service: %+v", body.Nodes)
	}
	if parents[svcID] == "" {
		t.Fatalf("service has no parent: %+v", body.Nodes)
	}
}

func TestNetworkOptionsEndpoint(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if _, err := d.Assets().Network().UpsertSegment(db.SegmentReq{
		CIDR: "10.9.0.0/24", Label: "办公内网", Layer: "internal",
	}); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/network/options", s.networkOptions)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/network/options", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Segments []db.NetworkSegment `json:"segments"`
		Pivots   []db.Pivot          `json:"pivots"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Segments) != 1 || body.Segments[0].Label != "办公内网" {
		t.Fatalf("segments = %+v", body.Segments)
	}
}

func TestGetAssetEndpoint(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	id, err := d.Assets().UpsertHTTPService(db.UpsertHTTPServiceReq{URL: "https://one.example.com"})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/assets/{id}", s.getAsset)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/assets/"+strconv.FormatInt(id, 10), nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var got db.Asset
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.ID != id || got.URL != "https://one.example.com" {
		t.Fatalf("asset = %+v", got)
	}
}
