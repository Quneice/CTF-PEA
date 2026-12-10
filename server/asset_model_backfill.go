package server

import (
	"context"
	"log"
	"time"
)

// startAssetModelBackfills runs the resumable asset-model v2 backfills in the
// background after startup. Each phase is idempotent and records its cursor in
// asset_model_migration, so a restart resumes where the last run stopped.
func (s *Server) startAssetModelBackfills() {
	if s == nil || s.m == nil || s.m.pg == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		defer cancel()
		pg := s.m.pg
		// Repair historical host/child status conflicts (an "offline" IP with a
		// live service beneath it) left by older probe writebacks. Run it first
		// and independently of the backfills: it is fast (set-based) and must
		// still happen when a later migration phase fails.
		if n, err := pg.Assets().ReconcileProbeHosts(); err != nil {
			log.Printf("[asset-backfill] probe host reconcile failed: %v", err)
		} else {
			log.Printf("[asset-backfill] reconciled %d host assets", n)
		}
		// 修复历史内网资产:segment/pivot 已关联但 network_position 仍是 unknown。
		if n, err := pg.NormalizeAssetNetworkPositions(); err != nil {
			log.Printf("[asset-backfill] network position normalize failed: %v", err)
		} else if n > 0 {
			log.Printf("[asset-backfill] normalized %d asset network positions", n)
		}
		for {
			report, err := pg.BackfillAssetModelV2(ctx, 500)
			if err != nil {
				log.Printf("[asset-backfill] details failed: %v", err)
				return
			}
			if report.Processed == 0 {
				break
			}
		}
		for {
			report, err := pg.BackfillAssetServices(ctx, 500)
			if err != nil {
				log.Printf("[asset-backfill] services failed: %v", err)
				return
			}
			if report.Processed == 0 {
				break
			}
		}
		for {
			report, err := pg.BackfillAssetMetadata(ctx, 500)
			if err != nil {
				log.Printf("[asset-backfill] metadata failed: %v", err)
				return
			}
			if report.Processed == 0 {
				break
			}
		}
		if _, err := pg.BackfillAssetOps(ctx, 500); err != nil {
			log.Printf("[asset-backfill] ops failed: %v", err)
			return
		}
		log.Printf("[asset-backfill] asset model v2 backfill complete")
	}()
}
