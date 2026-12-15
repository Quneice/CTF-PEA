package server

import (
	"os"
	"path/filepath"
	"strconv"
)

// purgeConversationArtifacts removes all on-disk state keyed by conv-<id>:
// the main transcript, subagent transcripts, the session work dir (attachments,
// generated scripts, cmd-output) and the experimental noa archive.
//
// Conversation ids are SQLite INTEGER PRIMARY KEY values and can be reused after
// the largest conversation is deleted. This helper therefore runs both when a
// conversation is deleted and right after a new conversation row is created, so
// an orphaned transcript of the previous incarnation is never resumed.
func purgeConversationArtifacts(dataDir string, id int64) {
	if dataDir == "" || id <= 0 {
		return
	}
	sid := "conv-" + strconv.FormatInt(id, 10)
	_ = os.Remove(filepath.Join(dataDir, "transcripts", sid+".jsonl"))
	_ = os.RemoveAll(filepath.Join(dataDir, "transcripts", sid))
	_ = os.RemoveAll(filepath.Join(dataDir, "sessions", sid))
	_ = os.RemoveAll(filepath.Join(dataDir, "noa", "chat-"+sid))
}
