package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// conversationArtifactPaths returns the per-conversation files/dirs that must not
// survive a delete: the chat transcript, subagent transcripts, the session work
// dir (attachments/scripts) and the noa archive.
func conversationArtifactPaths(dataDir string, id int64) []string {
	sid := "conv-" + strconv.FormatInt(id, 10)
	return []string{
		filepath.Join(dataDir, "transcripts", sid+".jsonl"),
		filepath.Join(dataDir, "transcripts", sid, "subagents", "agent-1.jsonl"),
		filepath.Join(dataDir, "sessions", sid, "attachment.txt"),
		filepath.Join(dataDir, "noa", "chat-"+sid, "archive.json"),
	}
}

func writeConversationArtifacts(t *testing.T, dataDir string, id int64) []string {
	t.Helper()
	paths := conversationArtifactPaths(dataDir, id)
	for _, p := range paths {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("stale"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return paths
}

func assertConversationArtifactsGone(t *testing.T, paths []string) {
	t.Helper()
	for _, p := range paths {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("conversation artifact still exists: %s (err=%v)", p, err)
		}
	}
}

func newConversationArtifactServer(t *testing.T) *Server {
	t.Helper()
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("manager unavailable: %v", err)
	}
	t.Cleanup(func() { m.Close() })
	ctx, cancel := context.WithCancel(context.Background())
	s := New(ctx, m, t.TempDir(), t.TempDir(), t.TempDir())
	t.Cleanup(func() {
		cancel()
		s.Close()
	})
	return s
}

func deleteConversationHTTP(t *testing.T, s *Server, id int64) *httptest.ResponseRecorder {
	t.Helper()
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodDelete, "/api/conversations/"+strconv.FormatInt(id, 10), nil)
	r.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, r)
	return rec
}

func TestConversationDeletePurgesArtifactsAndReusedIDStartsClean(t *testing.T) {
	s := newConversationArtifactServer(t)
	c, err := s.m.pg.CreateConversation("auto", "artifact cleanup", nil)
	if err != nil {
		t.Fatal(err)
	}
	stale := writeConversationArtifacts(t, s.m.dir, c.ID)

	if rec := deleteConversationHTTP(t, s, c.ID); rec.Code != http.StatusOK {
		t.Fatalf("DELETE = %d %s", rec.Code, rec.Body.String())
	}
	assertConversationArtifactsGone(t, stale)

	// Simulate leftovers from a crash or an older version. SQLite reuses the
	// largest deleted id, so the next conversation gets c.ID and must not resume
	// the stale transcript.
	stale = writeConversationArtifacts(t, s.m.dir, c.ID)
	c2, err := s.m.pg.CreateConversation("auto", "reused id starts clean", nil)
	if err != nil {
		t.Fatal(err)
	}
	if c2.ID != c.ID {
		t.Fatalf("expected SQLite to reuse id %d, got %d", c.ID, c2.ID)
	}
	assertConversationArtifactsGone(t, stale)
}

func TestConversationBatchDeletePurgesArtifacts(t *testing.T) {
	s := newConversationArtifactServer(t)
	c, err := s.m.pg.CreateConversation("auto", "batch artifact cleanup", nil)
	if err != nil {
		t.Fatal(err)
	}
	stale := writeConversationArtifacts(t, s.m.dir, c.ID)

	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	body := `{"ids":[` + strconv.FormatInt(c.ID, 10) + `]}`
	r := httptest.NewRequest(http.MethodPost, "/api/conversations/delete/batch", strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+tok)
	r.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, r)
	if rec.Code != http.StatusOK {
		t.Fatalf("batch DELETE = %d %s", rec.Code, rec.Body.String())
	}
	assertConversationArtifactsGone(t, stale)
}
