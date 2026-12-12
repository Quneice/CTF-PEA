package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func TestAsset360AndStatusRoutes(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	as := d.Assets()

	ipID, err := as.UpsertIP(db.UpsertIPReq{IP: "10.44.0.9"})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	if err := as.UpsertAssetStatus(db.AssetStatusInput{
		AssetID: ipID, OnlineStatus: "online", ActivityLevel: "high", ActivityScore: 80,
		CheckMethod: "tcp", ResponseTimeMS: 5,
	}); err != nil {
		t.Fatalf("upsert status: %v", err)
	}
	if err := as.EnsureDefaultAssetCategories(0); err != nil {
		t.Fatalf("seed categories: %v", err)
	}
	var catID int64
	if err := d.QueryRow(`SELECT id FROM asset_categories WHERE COALESCE(company_id,0)=0 AND code='oa'`).Scan(&catID); err != nil {
		t.Fatalf("load oa category: %v", err)
	}
	if err := as.SetAssetCategories(ipID, []int64{catID}); err != nil {
		t.Fatalf("set categories: %v", err)
	}
	if _, err := as.UpsertDNSRecord(db.DNSRecordInput{
		AssetID: ipID, RecordType: "PTR", Value: "host44.example.test", ResolvedIPAssetID: ipID,
	}); err != nil {
		t.Fatalf("upsert dns: %v", err)
	}
	certID, err := as.UpsertTLSCertificate(db.TLSCertInput{
		SHA256: "route-cert", Subject: "CN=host44.example.test", SAN: []string{"host44.example.test"},
	})
	if err != nil {
		t.Fatalf("upsert tls: %v", err)
	}
	if _, err := d.Exec(`INSERT INTO asset_tls_links(asset_id, cert_id, role) VALUES (?1, ?2, 'served')`, ipID, certID); err != nil {
		t.Fatalf("link tls: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/assets", s.listAssets)
	mux.HandleFunc("GET /api/assets/{id}/360", s.getAsset360)
	mux.HandleFunc("GET /api/assets/{id}/status", s.getAssetStatus)
	mux.HandleFunc("PUT /api/assets/{id}/status", s.putAssetStatus)
	mux.HandleFunc("PATCH /api/assets/{id}/status", s.putAssetStatus)
	mux.HandleFunc("GET /api/assets/{id}/status/events", s.listAssetStatusEvents)
	mux.HandleFunc("GET /api/assets/{id}/categories", s.listAssetCategoriesForAsset)
	mux.HandleFunc("POST /api/assets/{id}/categories", s.setAssetCategoriesForAsset)
	mux.HandleFunc("DELETE /api/assets/{id}/categories", s.clearAssetCategoriesForAsset)
	mux.HandleFunc("GET /api/assets/{id}/dns", s.listAssetDNS)
	mux.HandleFunc("GET /api/assets/{id}/tls", s.listAssetTLS)
	mux.HandleFunc("GET /api/asset-categories", s.listAssetCategories)
	mux.HandleFunc("POST /api/asset-categories", s.createAssetCategory)

	// 360 aggregation.
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/assets/%d/360", ipID), nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("360 status = %d body=%s", rec.Code, rec.Body.String())
	}
	var got struct {
		Asset      *db.Asset                `json:"asset"`
		Status     *db.AssetStatus          `json:"status"`
		Categories []db.AssetCategory       `json:"categories"`
		DNS        []db.AssetDNSRecord      `json:"dns"`
		TLS        []db.AssetTLSCertificate `json:"tls"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode 360: %v", err)
	}
	if got.Asset == nil || got.Asset.ID != ipID || got.Asset.IP != "10.44.0.9" {
		t.Fatalf("360 asset = %+v", got.Asset)
	}
	if got.Status == nil || got.Status.OnlineStatus != "online" {
		t.Fatalf("360 status = %+v", got.Status)
	}
	if len(got.Categories) != 1 || got.Categories[0].Code != "oa" {
		t.Fatalf("360 categories = %+v", got.Categories)
	}
	if len(got.DNS) != 1 || len(got.TLS) != 1 {
		t.Fatalf("360 dns/tls = %d/%d", len(got.DNS), len(got.TLS))
	}

	// PUT/PATCH status.
	rec = httptest.NewRecorder()
	body := `{"online_status":"offline","activity_level":"low","activity_score":12.5,"check_method":"manual"}`
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, fmt.Sprintf("/api/assets/%d/status", ipID), strings.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("patch status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/assets/%d/status", ipID), nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("get status = %d body=%s", rec.Code, rec.Body.String())
	}
	var status db.AssetStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatalf("decode status: %v", err)
	}
	if status.OnlineStatus != "offline" || status.ActivityLevel != "low" || status.ActivityScore != 12.5 {
		t.Fatalf("status after patch = %+v", status)
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/assets/%d/status/events", ipID), nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status events = %d body=%s", rec.Code, rec.Body.String())
	}
	var events []db.AssetStatusEvent
	if err := json.Unmarshal(rec.Body.Bytes(), &events); err != nil {
		t.Fatalf("decode events: %v", err)
	}
	if len(events) == 0 || events[0].AssetID != ipID {
		t.Fatalf("status events = %+v", events)
	}

	// Per-asset categories: list, replace and clear.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/assets/%d/categories", ipID),
		strings.NewReader(fmt.Sprintf(`{"category_ids":[%d]}`, catID))))
	if rec.Code != http.StatusOK {
		t.Fatalf("set categories = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/assets/%d/categories", ipID), nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list categories = %d body=%s", rec.Code, rec.Body.String())
	}
	var cats []db.AssetCategory
	if err := json.Unmarshal(rec.Body.Bytes(), &cats); err != nil || len(cats) != 1 {
		t.Fatalf("categories = %+v err=%v", cats, err)
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, fmt.Sprintf("/api/assets/%d/categories", ipID), nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("clear categories = %d body=%s", rec.Code, rec.Body.String())
	}

	// Global category list/create.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/asset-categories?company_id=0", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list global categories = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/asset-categories",
		strings.NewReader(`{"code":"custom_route","name":"自定义","category_type":"business_system"}`)))
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("create category = %d body=%s", rec.Code, rec.Body.String())
	}

	// DNS/TLS lists.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/assets/%d/dns", ipID), nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "host44.example.test") {
		t.Fatalf("dns = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/assets/%d/tls", ipID), nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "route-cert") {
		t.Fatalf("tls = %d body=%s", rec.Code, rec.Body.String())
	}

	// Old list API keeps its shape and legacy fields.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/assets?type=ip", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list assets = %d body=%s", rec.Code, rec.Body.String())
	}
	var list struct {
		Assets []*db.Asset `json:"assets"`
		Total  int         `json:"total"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	var found bool
	for _, a := range list.Assets {
		if a.ID == ipID {
			found = true
			if a.IP != "10.44.0.9" || a.OnlineStatus != "offline" {
				t.Fatalf("legacy/new fields = %q/%q", a.IP, a.OnlineStatus)
			}
		}
	}
	if !found {
		t.Fatalf("asset %d not in list: %+v", ipID, list.Assets)
	}

	// New list filters are folded into the DSL path.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/assets?type=ip&online_status=offline", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("filtered list = %d body=%s", rec.Code, rec.Body.String())
	}
	list.Assets = nil
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode filtered list: %v", err)
	}
	if len(list.Assets) != 1 || list.Assets[0].ID != ipID {
		t.Fatalf("online_status=offline list = %+v", list.Assets)
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/assets?type=ip&online_status=online", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("empty filtered list = %d body=%s", rec.Code, rec.Body.String())
	}
	list.Assets = nil
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode empty filtered list: %v", err)
	}
	if len(list.Assets) != 0 {
		t.Fatalf("online_status=online list = %+v", list.Assets)
	}
}

func TestTaskAssetContextRoutes(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	as := d.Assets()
	task, err := d.CreateTask("asset-context", "context route", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	assetID, err := as.UpsertRootDomain(db.UpsertRootDomainReq{Domain: "context-route.test", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	if _, err := d.Exec(`INSERT OR IGNORE INTO task_asset_links(task_id, asset_id, source, source_summary)
VALUES (?1, ?2, 'test', 'route fixture')`, task.ID, assetID); err != nil {
		t.Fatalf("link task asset: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/tasks/{id}/asset-context", s.getTaskAssetContext)
	mux.HandleFunc("PATCH /api/tasks/{id}/asset-context", s.patchTaskAssetContext)

	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/tasks/%d/asset-context", task.ID), nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("get context = %d body=%s", rec.Code, rec.Body.String())
	}
	var items []db.TaskAssetContext
	if err := json.Unmarshal(rec.Body.Bytes(), &items); err != nil || len(items) != 1 {
		t.Fatalf("context items = %+v err=%v", items, err)
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, fmt.Sprintf("/api/tasks/%d/asset-context", task.ID),
		strings.NewReader(fmt.Sprintf(`{"asset_id":%d,"network_position":"internal","engagement_state":"controlled"}`, assetID))))
	if rec.Code != http.StatusOK {
		t.Fatalf("patch context = %d body=%s", rec.Code, rec.Body.String())
	}
	items = nil
	if err := json.Unmarshal(rec.Body.Bytes(), &items); err != nil || len(items) != 1 {
		t.Fatalf("patched context = %+v err=%v", items, err)
	}
	if items[0].NetworkPosition != "internal" || items[0].EngagementState != "controlled" {
		t.Fatalf("patched fields = %+v", items[0])
	}
	var projection string
	if err := d.QueryRow(`SELECT network_position FROM assets WHERE id=?1`, assetID).Scan(&projection); err != nil {
		t.Fatalf("load network projection: %v", err)
	}
	if projection != "internal" {
		t.Fatalf("assets.network_position = %q, want internal", projection)
	}
}

func TestAssetOpsListRoutes(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	as := d.Assets()
	task, err := d.CreateTask("asset-ops-routes", "ops lists", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	assetID, err := as.UpsertRootDomain(db.UpsertRootDomainReq{Domain: "ops-routes.example.test", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	pathID, err := as.UpsertAssetAccessPath(db.AssetAccessPathInput{
		TaskID: task.ID, Name: "route-path", PathType: "vpn", TargetAssetID: assetID,
		Status: "available", Availability: "available",
	})
	if err != nil {
		t.Fatalf("upsert path: %v", err)
	}
	if _, err := as.UpsertAssetPrivilege(db.AssetPrivilegeInput{
		TaskID: task.ID, AssetID: assetID, Account: "routeuser", PrivilegeLevel: "admin", Status: "active",
	}); err != nil {
		t.Fatalf("upsert privilege: %v", err)
	}
	if _, err := as.UpsertAssetFoothold(db.AssetFootholdInput{
		TaskID: task.ID, AssetID: assetID, Mechanism: "cron", Name: "route-persist", Status: "active",
	}); err != nil {
		t.Fatalf("upsert foothold: %v", err)
	}
	if _, err := as.RecordAssetAttackStep(db.AssetAttackStepInput{
		TaskID: task.ID, StepType: "lateral_move", Title: "route-step", TargetAssetID: assetID,
	}); err != nil {
		t.Fatalf("record step: %v", err)
	}
	credID, err := as.UpsertAssetCredential(db.AssetCredentialInput{
		FirstTaskID: task.ID, Account: "routecred", SecretValue: "route-secret",
		TargetAssetID: assetID, Source: "test",
	})
	if err != nil {
		t.Fatalf("upsert credential: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/access-paths", s.listAccessPaths)
	mux.HandleFunc("PATCH /api/access-paths/{id}/status", s.updateAccessPathStatus)
	mux.HandleFunc("GET /api/asset-credentials", s.listAssetCredentials)
	mux.HandleFunc("POST /api/asset-credentials/{id}/usages", s.recordCredentialUsage)
	mux.HandleFunc("GET /api/asset-privileges", s.listAssetPrivileges)
	mux.HandleFunc("GET /api/asset-footholds", s.listAssetFootholds)
	mux.HandleFunc("GET /api/attack-steps", s.listAttackSteps)

	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	for path, want := range map[string]string{
		fmt.Sprintf("/api/access-paths?task_id=%d", task.ID):       "route-path",
		fmt.Sprintf("/api/asset-credentials?asset_id=%d", assetID): "routecred",
		fmt.Sprintf("/api/asset-privileges?task_id=%d", task.ID):   "routeuser",
		fmt.Sprintf("/api/asset-footholds?task_id=%d", task.ID):    "route-persist",
		fmt.Sprintf("/api/attack-steps?task_id=%d", task.ID):       "route-step",
	} {
		rec := get(path)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("%s = %d body=%s", path, rec.Code, rec.Body.String())
		}
	}

	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, fmt.Sprintf("/api/access-paths/%d/status", pathID),
		strings.NewReader(`{"status":"in_use","availability":"available","reason":"route test"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("update path = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/asset-credentials/%d/usages", credID),
		strings.NewReader(fmt.Sprintf(`{"task_id":%d,"asset_id":%d,"use_method":"login","result":"success"}`, task.ID, assetID))))
	if rec.Code != http.StatusOK {
		t.Fatalf("record usage = %d body=%s", rec.Code, rec.Body.String())
	}
	var usages int
	if err := d.QueryRow(`SELECT count(*) FROM asset_credential_usages WHERE credential_id=?1`, credID).Scan(&usages); err != nil {
		t.Fatalf("count usages: %v", err)
	}
	if usages != 1 {
		t.Fatalf("usages = %d", usages)
	}
}
