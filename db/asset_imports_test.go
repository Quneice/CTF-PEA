package db

import (
	"database/sql"
	"errors"
	"fmt"
	"testing"
	"time"
)

// =====================================================================
// 文件导入 10 万条的 db 层支撑:
//   - Existing* 大键集分块(SQLite 变量数上限内逐块查询)
//   - 批次计数累加(前端分块提交合并为一个导入批次)
// =====================================================================

func TestGetImportBatch(t *testing.T) {
	d, as, _ := testSetup(t)
	defer d.Close()

	key := fmt.Sprintf("imp_test_%d", time.Now().UnixNano())
	if _, err := as.CreateImportBatch(ImportBatch{BatchKey: key, Name: "n", SourceType: "file", FileName: "a.csv"}); err != nil {
		t.Fatal(err)
	}

	b, err := as.GetImportBatch(key)
	if err != nil {
		t.Fatal(err)
	}
	if b.BatchKey != key || b.Name != "n" || b.SourceType != "file" || b.FileName != "a.csv" {
		t.Errorf("GetImportBatch mismatch: %+v", b)
	}

	if _, err := as.GetImportBatch("imp_missing_key"); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("missing batch err=%v, want sql.ErrNoRows", err)
	}
}

func TestAddImportBatchCountersAccumulates(t *testing.T) {
	d, as, _ := testSetup(t)
	defer d.Close()

	key := fmt.Sprintf("imp_test_%d", time.Now().UnixNano())
	if _, err := as.CreateImportBatch(ImportBatch{BatchKey: key, Name: "chunked", SourceType: "file", FileName: "big.json"}); err != nil {
		t.Fatal(err)
	}

	// 三个分块依次累加:2000+2000+1999 条,成功/更新/失败各分块不同
	chunks := [][4]int64{{2000, 1500, 500, 0}, {2000, 1800, 200, 0}, {1999, 1999, 0, 0}}
	for _, c := range chunks {
		if err := as.AddImportBatchCounters(key, c[0], c[1], c[2], c[3]); err != nil {
			t.Fatal(err)
		}
	}

	b, err := as.GetImportBatch(key)
	if err != nil {
		t.Fatal(err)
	}
	if b.TotalFetched != 5999 || b.Imported != 5299 || b.Updated != 700 || b.Failed != 0 {
		t.Errorf("counters=(%d,%d,%d,%d), want (5999,5299,700,0)",
			b.TotalFetched, b.Imported, b.Updated, b.Failed)
	}

	// 未知批次必须报错,不能静默成功
	if err := as.AddImportBatchCounters("imp_missing_key", 1, 1, 0, 0); err == nil {
		t.Error("AddImportBatchCounters on missing batch should error")
	}
}

func TestExistingQueriesLargeKeySets(t *testing.T) {
	d, as, _ := testSetup(t)
	defer d.Close()

	const n = 32767 // 超过 SQLite 变量数默认上限,IN 必须分块才能存活
	urls := make([]string, n)
	domains := make([]string, n)
	ips := make([]string, n)
	for i := 0; i < n; i++ {
		urls[i] = fmt.Sprintf("http://ex-%d.example/", i)
		domains[i] = fmt.Sprintf("d-%d.example", i)
		// base-250 分解保证唯一:a·1 + b·250 + c·62500
		a, b, c := i%250, (i/250)%250, (i/62500)%250
		ips[i] = fmt.Sprintf("10.%d.%d.%d", c, b, a)
	}
	// 只入库前 100 个偶数位键(分块压力在查询键数 > SQLite 变量上限,
	// 不在行数;全量插入会把测试拖到 40s+)
	const seeded = 100
	for i := 0; i < seeded; i += 2 {
		if _, err := d.Exec(`INSERT INTO assets(type, service_type, service_name, url, port)
VALUES ('service','http','http',?1,80)`, urls[i]); err != nil {
			t.Fatal(err)
		}
		if _, err := d.Exec(`INSERT INTO assets(type, domain, root_domain)
VALUES ('subdomain',?1,?1)`, domains[i]); err != nil {
			t.Fatal(err)
		}
		if _, err := d.Exec(`INSERT INTO assets(type, ip) VALUES ('ip',?1)`, ips[i]); err != nil {
			t.Fatal(err)
		}
	}

	gotURLs, err := as.ExistingURLs(urls)
	if err != nil {
		t.Fatal(err)
	}
	if len(gotURLs) != seeded/2 {
		t.Errorf("ExistingURLs matched %d, want %d", len(gotURLs), seeded/2)
	}
	for i := 0; i < seeded; i += 2 {
		if !gotURLs[urls[i]] {
			t.Fatalf("ExistingURLs missing seeded %s", urls[i])
		}
	}

	gotDomains, err := as.ExistingDomains(domains)
	if err != nil {
		t.Fatal(err)
	}
	if len(gotDomains) != seeded/2 {
		t.Errorf("ExistingDomains matched %d, want %d", len(gotDomains), seeded/2)
	}

	gotIPs, err := as.ExistingIPs(ips)
	if err != nil {
		t.Fatal(err)
	}
	if len(gotIPs) != seeded/2 {
		t.Errorf("ExistingIPs matched %d, want %d", len(gotIPs), seeded/2)
	}
}

func TestExistingServiceKeysChunked(t *testing.T) {
	d, as, _ := testSetup(t)
	defer d.Close()

	const n = 1000 // 跨多个分块的元组数,验证行值 IN 分块的正确性
	keys := make([][4]string, n)
	for i := 0; i < n; i++ {
		keys[i] = [4]string{fmt.Sprintf("svc-%d.example", i), fmt.Sprintf("10.90.%d.%d", i/256, i%256), fmt.Sprint(1000 + i), "tcp"}
	}
	for i := 0; i < n; i += 2 {
		if _, err := d.Exec(`INSERT INTO assets(type, service_type, service_name, domain, ip, port)
VALUES ('service','other','tcp',?1,?2,?3)`, keys[i][0], keys[i][1], keys[i][2]); err != nil {
			t.Fatal(err)
		}
	}

	got, err := as.ExistingServiceKeys(keys)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != n/2 {
		t.Fatalf("ExistingServiceKeys matched %d, want %d", len(got), n/2)
	}
	for i := 0; i < n; i += 2 {
		if !got[keys[i]] {
			t.Fatalf("ExistingServiceKeys missing seeded %v", keys[i])
		}
	}
}
