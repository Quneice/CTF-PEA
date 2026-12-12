package server

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestEnsureInsertAssetsNetworkPositionSchema(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	old := json.RawMessage(`{"type":"object","properties":{"assets":{"type":"array","items":{"type":"object","properties":{"ip":{"type":"string"},"domain":{"type":"string"}}}}}}`)
	if err := d.SeedTool("insert_assets", "", old, json.RawMessage(`["worker"]`)); err != nil {
		t.Fatal(err)
	}
	s.ensureInternalAssetToolSchema()
	s.ensureInternalAssetToolSchema() // 幂等：第二次不得重复/破坏

	var raw []byte
	if err := d.QueryRow(`SELECT CAST(schema AS BLOB) FROM tools WHERE key='insert_assets'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Properties struct {
			Assets struct {
				Items struct {
					Properties map[string]struct {
						Type string   `json:"type"`
						Enum []string `json:"enum"`
					} `json:"properties"`
				} `json:"items"`
			} `json:"assets"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatalf("schema is not valid JSON: %v\n%s", err, raw)
	}
	props := schema.Properties.Assets.Items.Properties
	if _, ok := props["ip"]; !ok {
		t.Fatalf("existing property ip was lost: %s", raw)
	}
	pos, ok := props["network_position"]
	if !ok {
		t.Fatalf("network_position missing: %s", raw)
	}
	if pos.Type != "string" || len(pos.Enum) != 3 {
		t.Fatalf("network_position = %+v", pos)
	}
	// 描述必须告诉模型内网填 internal，否则字段形同虚设。
	if !strings.Contains(string(raw), "internal") {
		t.Fatalf("network_position description lacks internal hint: %s", raw)
	}
}

func TestEnsureInsertAssetsSchemaLeavesOtherToolsAlone(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if err := d.SeedTool("insert_assets", "", json.RawMessage(`{}`), json.RawMessage(`[]`)); err != nil {
		t.Fatal(err)
	}
	if err := d.SeedTool("http_request", "", json.RawMessage(`{"type":"object"}`), json.RawMessage(`[]`)); err != nil {
		t.Fatal(err)
	}
	s.ensureInternalAssetToolSchema()
	var other []byte
	if err := d.QueryRow(`SELECT CAST(schema AS BLOB) FROM tools WHERE key='http_request'`).Scan(&other); err != nil {
		t.Fatal(err)
	}
	if string(other) != `{"type":"object"}` {
		t.Fatalf("other tool schema changed: %s", other)
	}
}

func TestSeedInternalAssetToolBindingsIdempotent(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	for _, key := range []string{"register_network_segment", "register_pivot", "list_network_map"} {
		if err := d.SeedTool(key, "", json.RawMessage(`{}`), json.RawMessage(`["worker"]`)); err != nil {
			t.Fatal(err)
		}
	}
	s.seedInternalAssetToolBindings()
	s.seedInternalAssetToolBindings()

	for key, want := range map[string][]string{
		"register_network_segment": {"pentest", "auto"},
		"register_pivot":           {"pentest"},
		"list_network_map":         {"pentest", "auto"},
	} {
		var raw []byte
		if err := d.QueryRow(`SELECT CAST(agents AS BLOB) FROM tools WHERE key=?1`, key).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var agents []string
		if err := json.Unmarshal(raw, &agents); err != nil {
			t.Fatal(err)
		}
		for _, w := range want {
			n := 0
			for _, a := range agents {
				if a == w {
					n++
				}
			}
			if n != 1 {
				t.Fatalf("%s: agent %s appears %d times in %v", key, w, n, agents)
			}
		}
		if agents[0] != "worker" {
			t.Fatalf("%s: existing worker binding lost: %v", key, agents)
		}
	}
}
