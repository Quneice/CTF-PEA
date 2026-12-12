package assetimport

import (
	"bytes"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"
)

// buildXlsx 在测试内生成确定性的 xlsx(二进制样本不入 testdata)。
func buildXlsx(t *testing.T, sheet string, rows [][]any) []byte {
	t.Helper()
	f := excelize.NewFile()
	defer f.Close()
	for i, row := range rows {
		cell, _ := excelize.CoordinatesToCellName(1, i+1)
		if _, err := f.NewSheet(sheet); i == 0 && err != nil && sheet != "Sheet1" {
			t.Fatal(err)
		}
		for j, v := range row {
			c, _ := excelize.CoordinatesToCellName(j+1, i+1)
			if err := f.SetCellValue(sheet, c, v); err != nil {
				t.Fatal(err)
			}
		}
		_ = cell
	}
	if sheet != "Sheet1" {
		if err := f.DeleteSheet("Sheet1"); err != nil {
			t.Fatal(err)
		}
	}
	buf, err := f.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func fofaXlsxRows() [][]any {
	return [][]any{
		{"host", "ip", "port", "protocol", "domain", "link", "title", "server", "icp", "os", "country_name", "city", "asn", "org", "banner", "cert", "favicon", "lastupdatetime"},
		{"www.ximport.io", "203.0.113.40", 443, "https", "ximport.io", "https://www.ximport.io/", "X Site", "nginx", "", "Linux", "中国", "北京", "AS4134", "CHINANET", "HTTP/1.1 200", "", "", "2026-11-30 08:00:00"},
	}
}

func TestParseFofaXlsx(t *testing.T) {
	data := buildXlsx(t, "Sheet1", fofaXlsxRows())
	records, detected, _, err := ParseFile(data)
	if err != nil {
		t.Fatal(err)
	}
	if detected.Engine != "fofa" || detected.Container != "xlsx" {
		t.Fatalf("detected: %+v", detected)
	}
	if len(records) != 1 {
		t.Fatalf("records: %d", len(records))
	}
	r := records[0]
	if r.Engine != "fofa" || r.IP != "203.0.113.40" || r.Port != 443 || r.Domain != "ximport.io" || r.Title != "X Site" || r.OS != "Linux" || r.Country != "中国" {
		t.Fatalf("mapping: %+v", r)
	}
}

func TestParseHunterXlsx(t *testing.T) {
	rows := [][]any{
		{"URL", "IP", "端口", "协议", "域名", "网站标题", "状态码", "组件", "最近更新"},
		{"https://www.hximport.com/", "198.51.100.60", 443, "https", "www.hximport.com", "H Site", 200, "Nginx;1.20|Shiro", "2026-11-29 12:00:00"},
	}
	records, detected, _, err := ParseFile(buildXlsx(t, "Sheet1", rows))
	if err != nil {
		t.Fatal(err)
	}
	if detected.Engine != "hunter" || detected.Container != "xlsx" {
		t.Fatalf("detected: %+v", detected)
	}
	r := records[0]
	if r.Engine != "hunter" || r.URL != "https://www.hximport.com/" || r.IP != "198.51.100.60" || r.Port != 443 ||
		r.Domain != "www.hximport.com" || r.Title != "H Site" || r.StatusCode != 200 {
		t.Fatalf("mapping: %+v", r)
	}
	if len(r.Technologies) != 2 || r.Technologies[0] != "Nginx 1.20" || r.Technologies[1] != "Shiro" {
		t.Fatalf("components: %v", r.Technologies)
	}
}

func TestParseQuakeJSON(t *testing.T) {
	b, err := os.ReadFile("testdata/quake_export.json")
	if err != nil {
		t.Fatal(err)
	}
	records, detected, _, err := ParseFile(b)
	if err != nil {
		t.Fatal(err)
	}
	if detected.Engine != "quake" || detected.Container != "json" {
		t.Fatalf("detected: %+v", detected)
	}
	if len(records) != 1 || records[0].Engine != "quake" || records[0].IP != "203.0.113.60" ||
		records[0].Title != "Q Site" || records[0].Country != "中国" {
		t.Fatalf("mapping: %+v", records)
	}
}

func TestParseShodanJSON(t *testing.T) {
	b, err := os.ReadFile("testdata/shodan_export.json")
	if err != nil {
		t.Fatal(err)
	}
	records, detected, _, err := ParseFile(b)
	if err != nil {
		t.Fatal(err)
	}
	if detected.Engine != "shodan" || detected.Container != "json" {
		t.Fatalf("detected: %+v", detected)
	}
	if len(records) != 1 || records[0].Engine != "shodan" || records[0].IP != "203.0.113.70" ||
		records[0].Domain != "www.sexport.org" || records[0].RootDomain != "sexport.org" ||
		records[0].Country != "Japan" {
		t.Fatalf("mapping: %+v", records)
	}
}

func TestParseFofaCSV(t *testing.T) {
	b, err := os.ReadFile("testdata/fofa_export.csv")
	if err != nil {
		t.Fatal(err)
	}
	records, detected, _, err := ParseFile(b)
	if err != nil {
		t.Fatal(err)
	}
	if detected.Engine != "fofa" || detected.Container != "csv" {
		t.Fatalf("detected: %+v", detected)
	}
	if len(records) != 2 {
		t.Fatalf("records: %d", len(records))
	}
	if records[0].IP != "203.0.113.50" || records[0].Title != "CSV Site" || records[0].ICP != "京ICP备2号" {
		t.Fatalf("mapping: %+v", records[0])
	}
	if records[1].OS != "Windows" || records[1].Port != 8080 {
		t.Fatalf("row2: %+v", records[1])
	}
}

// TestParseCSVBeyondOldCap:文件导入 10 万条口径——超过旧解析层上限(1000)
// 的文件必须完整解析且不置 truncated(2026-12-04 用户反馈:1.3 万行 CSV 被
// 截断报「超出上限」)。真实截断只允许发生在与 server 预览 cap(10 万)对齐处。
func TestParseCSVBeyondOldCap(t *testing.T) {
	header, err := os.ReadFile("testdata/fofa_export.csv")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimRight(string(header), "\r\n"), "\n")
	if len(lines) < 2 {
		t.Fatalf("unexpected testdata shape: %d lines", len(lines))
	}
	rows := []string{lines[0]}
	for i := 0; i < 1500; i++ {
		rows = append(rows, lines[1+i%2])
	}
	records, _, truncated, err := ParseFile([]byte(strings.Join(rows, "\n")))
	if err != nil {
		t.Fatal(err)
	}
	if truncated {
		t.Fatalf("1500 rows must not be truncated under the 100k cap")
	}
	if len(records) != 1500 {
		t.Fatalf("records: %d, want 1500", len(records))
	}
}

func TestParseGB18030CSV(t *testing.T) {
	b, err := os.ReadFile("testdata/gb18030.csv")
	if err != nil {
		t.Fatal(err)
	}
	records, _, _, err := ParseFile(b)
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 1 {
		t.Fatalf("records: %d", len(records))
	}
	// host 列语义是 URL;断言 GB18030 编码被正确解码为 UTF-8
	if !strings.HasPrefix(records[0].URL, "北京") {
		t.Fatalf("gb18030 decode wrong: %+v", records[0])
	}
}

func TestParseExplicitFormat(t *testing.T) {
	b, err := os.ReadFile("testdata/fofa_export.csv")
	if err != nil {
		t.Fatal(err)
	}
	records, _, err := ParseFileAs(b, DetectedFormat{Engine: "fofa", Container: "csv"})
	if err != nil || len(records) != 2 {
		t.Fatalf("explicit format: %d %v", len(records), err)
	}
	if _, _, err := ParseFileAs(b, DetectedFormat{Engine: "fofa", Container: "json"}); err == nil {
		t.Fatal("mismatched container must error")
	}
}

func TestParseSizeCap(t *testing.T) {
	oldCap := maxParseBytes
	maxParseBytes = 1 << 20 // 1MB
	defer func() { maxParseBytes = oldCap }()

	huge := make([]byte, maxParseBytes+1)
	if _, _, _, err := ParseFile(huge); err == nil {
		t.Fatal("oversize must be rejected")
	}
	// unknown format
	if _, _, _, err := ParseFile([]byte("random text without structure \x01\x02")); err == nil {
		t.Fatal("unrecognized content must error")
	}
	_ = bytes.MinRead
}

// TestParseTruncatedFlag(终审 Important#6):超限静默截断必须上报,否则用户
// 导入大导出文件时不知道丢了记录。上限可注入后收缩验证截断语义本身
// (100k 全量截断由 TestParseCSVBeyondOldCap 反向覆盖:不得到处乱截)。
func TestParseTruncatedFlag(t *testing.T) {
	oldCap := maxParseRecords
	maxParseRecords = 50
	defer func() { maxParseRecords = oldCap }()

	var buf strings.Builder
	buf.WriteString("host,ip,port,protocol,domain,title\n")
	for i := 0; i < 51; i++ {
		fmt.Fprintf(&buf, "h%d.example.io,203.0.113.%d,443,https,example.io,T%d\n", i, i%250+1, i)
	}
	records, _, truncated, err := ParseFile([]byte(buf.String()))
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 50 {
		t.Fatalf("records capped at 50: %d", len(records))
	}
	if !truncated {
		t.Fatal("over-cap parse must report truncated=true")
	}
}

// FOFA 导出常带引号字段:title 里有逗号/换行,host 与 link 同时存在。
// 必须按标准 CSV 解析且 URL 优先取带 scheme 的 link 列。
func TestParseFofaCSVQuotedFields(t *testing.T) {
	data := "\ufeffhost,ip,port,protocol,title,domain,country,city,link,org\n" +
		`"helpify.prodify.co.in",183.82.113.68,80,http,"Frappe, Inc ""ticket""",prodify.co.in,IN,Hyderabad,http://helpify.prodify.co.in,Org` + "\n" +
		`"193.187.94.144:3000",193.187.94.144,3000,http,"line1` + "\n" + `line2",,RU,Moscow,http://193.187.94.144:3000,Org` + "\n"
	records, detected, _, err := ParseFile([]byte(data))
	if err != nil {
		t.Fatal(err)
	}
	if detected.Engine != "fofa" || detected.Container != "csv" {
		t.Fatalf("detected: %+v", detected)
	}
	if len(records) != 2 {
		t.Fatalf("records: %d, want 2", len(records))
	}
	r := records[0]
	if r.IP != "183.82.113.68" || r.Domain != "prodify.co.in" || r.URL != "http://helpify.prodify.co.in" ||
		r.Title != `Frappe, Inc "ticket"` || r.Port != 80 {
		t.Fatalf("row1: %+v", r)
	}
	r2 := records[1]
	if r2.IP != "193.187.94.144" || r2.Domain != "" || r2.URL != "http://193.187.94.144:3000" || !strings.Contains(r2.Title, "line1") {
		t.Fatalf("row2: %+v", r2)
	}
}
