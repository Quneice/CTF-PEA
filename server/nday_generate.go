package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Autumn-27/norma/llm"
	"github.com/Quneice/CTF-PEA/llmrec"
	ndaylib "github.com/Quneice/CTF-PEA/nday"
)

// startNdayGeneration queues one async generation. Only one may run at a time;
// the request returns the generation id for polling.
func (s *Server) startNdayGeneration(docID int64) (int64, error) {
	st := s.ndayStore()
	if st == nil {
		return 0, fmt.Errorf("Nday 索引库未初始化")
	}
	if _, _, ok := s.globalProvider(); !ok {
		return 0, fmt.Errorf("请先在 LLM 配置中设置全局激活模型")
	}
	select {
	case s.ndayGenSem <- struct{}{}:
	default:
		return 0, fmt.Errorf("已有 Nday POC 生成任务在运行，请稍后再试")
	}
	doc, err := st.GetDoc(docID)
	if err != nil {
		<-s.ndayGenSem
		return 0, err
	}
	gen, err := st.CreateGeneration(docID)
	if err != nil {
		<-s.ndayGenSem
		return 0, err
	}
	go func() {
		defer func() { <-s.ndayGenSem }()
		s.runNdayGeneration(s.ctx, gen.ID, doc)
	}()
	return gen.ID, nil
}

func (s *Server) runNdayGeneration(ctx context.Context, genID int64, doc *ndaylib.Doc) {
	st := s.ndayStore()
	if st == nil {
		return
	}
	fail := func(msg string) {
		log.Printf("[nday] generation %d failed: %s", genID, msg)
		_ = st.UpdateGeneration(genID, ndaylib.GenFailed, "[]", "", msg, nil)
	}
	_ = st.UpdateGeneration(genID, ndaylib.GenRunning, "[]", "", "", nil)
	prov, _, ok := s.globalProvider()
	if !ok {
		fail("未配置可用的全局 LLM")
		return
	}
	runCtx, cancel := context.WithTimeout(ctx, 180*time.Second)
	defer cancel()
	runCtx = llmrec.WithWorker(runCtx, "nday")
	system, user := ndaylib.GenerationPrompt(*doc)
	temp := 0.2
	req := llm.CompletionRequest{
		System:      []string{system},
		Messages:    []llm.Message{llm.UserText(user)},
		MaxTokens:   8192,
		Temperature: &temp,
		Thinking:    "disabled",
	}
	msg, _, _, err := prov.Complete(runCtx, req)
	if err != nil {
		fail("LLM 调用失败: " + err.Error())
		return
	}
	res, err := ndaylib.ParseGenerationJSON(msg.Text())
	if err != nil {
		fail(err.Error())
		return
	}
	missing, _ := json.Marshal(res.Missing)
	if !res.Eligible {
		_ = st.UpdateGeneration(genID, ndaylib.GenIneligible, string(missing), res.Reason, "", nil)
		return
	}
	v := ndaylib.StaticValidate(res.Poc.Code)
	name := strings.TrimSpace(res.Poc.Name)
	if name == "" {
		name = doc.Title
	}
	p, err := st.CreatePoc(doc.ID, name, res.Poc.Code, "ai", doc.CVE, doc.Vendor, v)
	if err != nil {
		fail("保存 POC 失败: " + err.Error())
		return
	}
	status := ndaylib.GenEligible
	if !v.OK {
		status = ndaylib.GenInvalid
	}
	_ = st.UpdateGeneration(genID, status, string(missing), res.Reason, "", &p.ID)
}

func (s *Server) ndayGeneratePoc(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "无效的文档 id")
		return
	}
	genID, err := s.startNdayGeneration(id)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"generation_id": genID})
}

func (s *Server) ndayGetGeneration(w http.ResponseWriter, r *http.Request) {
	st := s.ndayStore()
	if st == nil {
		writeErr(w, http.StatusServiceUnavailable, "Nday 索引库未初始化")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "无效的 generation id")
		return
	}
	gen, err := st.GetGeneration(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, gen)
}
