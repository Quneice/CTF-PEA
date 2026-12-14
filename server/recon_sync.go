// recon_sync.go —— sidecar → recon_records 后台同步器。
// 周期拉取 sidecar GET /api/jobs，把白名单工具、status=success 且未入库的 job
// 归一化落库（手动 + AI 跑的都进同一份情报历史）。sidecar 不可达时记录日志并
// 退避到下一拍，绝不影响任务运行。
package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

// reconSyncInterval 生产轮询周期；测试可临时调小。
var reconSyncInterval = 15 * time.Second

// reconSyncFetchLimit 单次拉取的 job 数上限（sidecar 端上限即 1000）。
const reconSyncFetchLimit = 1000

// reconJobView 只解码同步器关心的 JobView 子集（snake_case JSON）。
type reconJobView struct {
	ID         string         `json:"id"`
	ToolID     string         `json:"tool_id"`
	Status     string         `json:"status"`
	Params     map[string]any `json:"params"`
	Data       map[string]any `json:"data"`
	Stdout     string         `json:"stdout"`
	CreatedAt  string         `json:"created_at"`
	DurationMS int64          `json:"duration_ms"`
}

// StartReconSync 启动后台同步循环。未配置 sidecar 时 no-op；可安全重复调用。
func (s *Server) StartReconSync() {
	if s.pentestTools == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(reconSyncInterval)
		defer ticker.Stop()
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-ticker.C:
				if err := s.reconSyncOnce(); err != nil {
					log.Printf("[recon-sync] 同步失败(下一拍重试): %v", err)
				}
			}
		}
	}()
}

// reconSyncOnce 执行一轮同步：拉取 → 过滤 → 去重 → 归一化入库。
// 返回错误供调用方记录；nil sidecar / nil store 时 no-op。
func (s *Server) reconSyncOnce() error {
	if s.pentestTools == nil || s.m == nil {
		return nil
	}
	as := s.m.Assets()
	if as == nil {
		return nil
	}
	rs := as.Recon()

	ctx := s.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	url := s.pentestTools.baseURL.String() + "/api/jobs?limit=" + fmt.Sprint(reconSyncFetchLimit)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+s.pentestTools.adminToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("sidecar GET /api/jobs status=%d", resp.StatusCode)
	}
	var payload struct {
		Jobs []reconJobView `json:"jobs"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return err
	}

	intelBudget := intelJobSyncBudget
	for _, j := range payload.Jobs {
		if j.ID == "" || j.Status != "success" {
			continue
		}
		// 敏感信息采集覆盖所有成功 job（含非侦察白名单的 sqlmap 等）。
		if intelBudget > 0 {
			ingested, err := s.ingestJobIntel(j)
			if err != nil {
				log.Printf("[intel-scan] job %s 处理失败: %v", j.ID, err)
			}
			if ingested {
				intelBudget--
			}
		}
		if !reconToolIDs[j.ToolID] {
			continue
		}
		exists, err := rs.HasJobID(j.ID)
		if err != nil {
			return err
		}
		if exists {
			continue
		}
		deleted, err := rs.IsDeleted(j.ID)
		if err != nil {
			return err
		}
		if deleted {
			continue // 用户删过的记录不复活
		}
		target, root, summary, ok := normalizeRecon(j.ToolID, j.Params, j.Data)
		if !ok {
			continue
		}
		rec := &db.ReconRecord{
			JobID:        j.ID,
			ToolID:       j.ToolID,
			Target:       target,
			RootDomain:   root,
			Params:       j.Params,
			Summary:      summary,
			StdoutTail:   tail(j.Stdout, reconStdoutTail),
			JobCreatedAt: j.CreatedAt,
		}
		if err := rs.Upsert(rec); err != nil {
			return err
		}
		// 资产库自动入库:不依赖 AI 是否记得调用 insert_assets。
		s.ingestReconAssets(j.ToolID, target, summary)
	}
	return nil
}

// tail 取字符串尾部 max 字节（按字节截断,摘要展示用足够）。
func tail(s string, max int) string {
	if max <= 0 || len(s) <= max {
		return s
	}
	return s[len(s)-max:]
}
