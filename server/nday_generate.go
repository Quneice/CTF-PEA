package server

import (
	"context"
	"encoding/json"
	"errors"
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

// errNdayPocAlreadyGenerated blocks reruns for documents that already own a POC.
var errNdayPocAlreadyGenerated = errors.New("该文档已生成过 POC；请先在 POC 库删除现有 POC 后再重新生成")

// startNdayGeneration queues one async generation. Only one may run at a time;
// the request returns the generation id for polling.
func (s *Server) startNdayGeneration(docID int64) (int64, error) {
	st := s.ndayStore()
	if st == nil {
		return 0, fmt.Errorf("Nday 索引库未初始化")
	}
	select {
	case s.ndayGenSem <- struct{}{}:
	default:
		return 0, fmt.Errorf("已有 Nday POC 生成任务在运行，请稍后再试")
	}
	release := func() { <-s.ndayGenSem }
	doc, err := st.GetDoc(docID)
	if err != nil {
		release()
		return 0, err
	}
	count, err := st.CountPocsForDoc(docID)
	if err != nil {
		release()
		return 0, err
	}
	if count > 0 {
		release()
		return 0, errNdayPocAlreadyGenerated
	}
	if _, _, ok := s.globalProvider(); !ok {
		release()
		return 0, fmt.Errorf("请先在 LLM 配置中设置全局激活模型")
	}
	gen, err := st.CreateGeneration(docID)
	if err != nil {
		release()
		return 0, err
	}
	go func() {
		defer release()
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
		_ = st.UpdateGeneration(genID, ndaylib.GenFailed, "[]", "", msg, nil, nil)
	}
	_ = st.UpdateGeneration(genID, ndaylib.GenRunning, "[]", "", "", nil, nil)
	prov, _, ok := s.globalProvider()
	if !ok {
		fail("未配置可用的全局 LLM")
		return
	}
	runCtx, cancel := context.WithTimeout(ctx, 300*time.Second)
	defer cancel()
	runCtx = llmrec.WithWorker(runCtx, "nday")
	system, user := ndaylib.GenerationPrompt(*doc)
	temp := 0.1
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
	if !res.Eligible {
		missing, _ := json.Marshal(res.Missing)
		_ = st.UpdateGeneration(genID, ndaylib.GenIneligible, string(missing), res.Reason, "", nil, nil)
		return
	}

	// One automatic repair round: feed static-validation errors back to the model
	// and prefer the second response when it parses.
	pythonErrs, nucleiErrs := generationValidationErrors(res)
	if len(pythonErrs) > 0 || len(nucleiErrs) > 0 {
		repairReq := req
		repairReq.Messages = []llm.Message{
			llm.UserText(user),
			{Role: llm.RoleAssistant, Content: []llm.ContentBlock{llm.TextBlock(msg.Text())}},
			llm.UserText(ndaylib.RepairInstruction(pythonErrs, nucleiErrs)),
		}
		if repaired, _, _, repairErr := prov.Complete(runCtx, repairReq); repairErr == nil {
			if parsed, parseErr := ndaylib.ParseGenerationJSON(repaired.Text()); parseErr == nil {
				res = parsed
			}
		}
		if !res.Eligible {
			missing, _ := json.Marshal(res.Missing)
			_ = st.UpdateGeneration(genID, ndaylib.GenIneligible, string(missing), res.Reason, "", nil, nil)
			return
		}
	}

	missing, _ := json.Marshal(res.Missing)
	pythonPoc, nucleiPoc, saveErrs := s.saveGeneratedPocs(st, doc, res)
	status := ndaylib.GenEligible
	if pythonPoc == nil || nucleiPoc == nil ||
		pythonPoc.Status != ndaylib.PocReady || nucleiPoc.Status != ndaylib.PocReady {
		status = ndaylib.GenInvalid
	}
	var pythonID, nucleiID *int64
	if pythonPoc != nil {
		pythonID = &pythonPoc.ID
	}
	if nucleiPoc != nil {
		nucleiID = &nucleiPoc.ID
	}
	_ = st.UpdateGeneration(genID, status, string(missing), res.Reason, strings.Join(saveErrs, "；"), pythonID, nucleiID)
}

// generationValidationErrors returns the static-check errors for both artifacts.
func generationValidationErrors(res ndaylib.GenerationResult) (pythonErrs, nucleiErrs []string) {
	if res.Python == nil {
		pythonErrs = []string{"模型未返回 Python 代码（python.code 缺失）"}
	} else {
		pythonErrs = ndaylib.StaticValidate(res.Python.Code).Errors
	}
	if res.Nuclei == nil {
		nucleiErrs = []string{"模型未返回 Nuclei YAML（nuclei.code 缺失）"}
	} else {
		nucleiErrs = ndaylib.ValidateNucleiYAML(res.Nuclei.Code).Errors
	}
	return pythonErrs, nucleiErrs
}

// saveGeneratedPocs stores whichever artifacts the model produced. Invalid
// drafts are still stored (status invalid) so the user can edit them.
func (s *Server) saveGeneratedPocs(st *ndaylib.Store, doc *ndaylib.Doc, res ndaylib.GenerationResult) (*ndaylib.Poc, *ndaylib.Poc, []string) {
	var pythonPoc, nucleiPoc *ndaylib.Poc
	var errs []string
	if res.Python != nil {
		v := ndaylib.StaticValidate(res.Python.Code)
		if !v.OK {
			errs = append(errs, "Python: "+strings.Join(v.Errors, "；"))
		}
		name := strings.TrimSpace(res.Python.Name)
		if name == "" {
			name = doc.Title
		}
		poc, err := st.CreatePoc(doc.ID, name, res.Python.Code, "ai", doc.CVE, doc.Vendor, ndaylib.PocLanguagePython, v)
		if err != nil {
			errs = append(errs, "保存 Python POC 失败: "+err.Error())
		} else {
			pythonPoc = poc
		}
	} else {
		errs = append(errs, "Python 未生成")
	}
	if res.Nuclei != nil {
		v := ndaylib.ValidateNucleiYAML(res.Nuclei.Code)
		if !v.OK {
			errs = append(errs, "Nuclei: "+strings.Join(v.Errors, "；"))
		}
		name := strings.TrimSpace(res.Nuclei.Name)
		if name == "" {
			name = doc.Title + " (Nuclei)"
		}
		poc, err := st.CreatePoc(doc.ID, name, res.Nuclei.Code, "ai", doc.CVE, doc.Vendor, ndaylib.PocLanguageNuclei, v)
		if err != nil {
			errs = append(errs, "保存 Nuclei POC 失败: "+err.Error())
		} else {
			nucleiPoc = poc
		}
	} else {
		errs = append(errs, "Nuclei YAML 未生成")
	}
	return pythonPoc, nucleiPoc, errs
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
		if errors.Is(err, errNdayPocAlreadyGenerated) {
			writeErr(w, http.StatusConflict, err.Error())
			return
		}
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
