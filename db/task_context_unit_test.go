package db

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestApplyTaskLLMContextExposesOnlyReadyProfileIDs(t *testing.T) {
	t.Parallel()
	active := int64(2)
	task := &Task{}
	applyTaskLLMContext(task, nil, &active, 7, []TaskLLMProfile{
		{ProfileID: 1, Status: "quota_exhausted"},
		{ProfileID: 2, Status: "ready"},
		{ProfileID: 3, Status: "ready"},
		{ProfileID: 4, Status: "quota_exhausted"},
	})
	if len(task.LLMProfileIDs) != 4 {
		t.Fatalf("all chain ids = %v, want 4 entries for display", task.LLMProfileIDs)
	}
	if len(task.LLMProfileReadyIDs) != 2 || task.LLMProfileReadyIDs[0] != 2 || task.LLMProfileReadyIDs[1] != 3 {
		t.Fatalf("ready ids = %v, want [2 3]", task.LLMProfileReadyIDs)
	}
}

func TestTruncateUTF8PreservesValidEncoding(t *testing.T) {
	t.Parallel()
	input := strings.Repeat("额度不足", 400)
	got := truncateUTF8(input, 1000)
	if len(got) > 1000 {
		t.Fatalf("truncated value has %d bytes, want at most 1000", len(got))
	}
	if !utf8.ValidString(got) {
		t.Fatalf("truncated value is not valid UTF-8: %q", got[len(got)-8:])
	}
}

func TestTruncateUTF8RepairsInvalidInput(t *testing.T) {
	t.Parallel()
	got := truncateUTF8("bad\xffvalue", 1000)
	if !utf8.ValidString(got) {
		t.Fatalf("repaired value is not valid UTF-8: %q", got)
	}
}
