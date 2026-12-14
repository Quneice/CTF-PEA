package nday

import "testing"

func TestPocRunLifecycle(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	poc, err := s.CreatePoc(docID, "run fixture", validPocFixture, "manual", "", "", PocLanguagePython, StaticValidate(validPocFixture))
	if err != nil {
		t.Fatal(err)
	}
	runID, err := s.StartPocRun(poc.ID, 7, "http://127.0.0.1:1")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.FinishPocRun(runID, RunVulnerable, 0, `{"vulnerable":true}`, "", "fixture", "target=..."); err != nil {
		t.Fatal(err)
	}
	runs, err := s.ListPocRuns(PocRunFilter{PocID: poc.ID, Page: 1, PageSize: 10})
	if err != nil || len(runs) != 1 {
		t.Fatalf("runs = %+v, %v", runs, err)
	}
	if runs[0].Status != RunVulnerable || runs[0].TaskID != 7 || runs[0].Evidence != "fixture" || runs[0].FinishedAt == nil {
		t.Fatalf("run = %+v", runs[0])
	}
	got, err := s.GetPoc(poc.ID)
	if err != nil || got.RunCount != 1 || got.LastRunAt == nil {
		t.Fatalf("poc counters = %+v, %v", got, err)
	}
}
