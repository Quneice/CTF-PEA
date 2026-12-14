package server

import (
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	ndaylib "github.com/Quneice/CTF-PEA/nday"
)

// ndayBuildState is the JSON-visible index build progress.
type ndayBuildState struct {
	Running    bool   `json:"running"`
	Phase      string `json:"phase,omitempty"`
	Total      int    `json:"total"`
	Done       int    `json:"done"`
	Current    string `json:"current,omitempty"`
	Error      string `json:"error,omitempty"`
	StartedAt  string `json:"started_at,omitempty"`
	FinishedAt string `json:"finished_at,omitempty"`
}

type ndayStatusResponse struct {
	Root string `json:"root"`
	// DefaultRoot is only populated while no root has ever been saved, so the
	// GUI can offer a detected library without overriding a deliberate reset.
	DefaultRoot string         `json:"default_root,omitempty"`
	Docs        int            `json:"docs"`
	Pocs        int            `json:"pocs"`
	Build       ndayBuildState `json:"build"`
	Error       string         `json:"error,omitempty"`

	NucleiPath    string `json:"nuclei_path,omitempty"`
	NucleiFound   bool   `json:"nuclei_found"`
	NucleiVersion string `json:"nuclei_version,omitempty"`
}

// initNday reads the saved root and starts a background sync when it exists.
// The index DB itself is opened lazily: most server tests never touch Nday, and
// an always-open file under dataDir would break TempDir cleanup on Windows.
func (s *Server) initNday() {
	if s.m == nil || s.m.pg == nil {
		return
	}
	root, ok, err := s.m.pg.GetSetting("nday.root")
	if err != nil || !ok || strings.TrimSpace(root) == "" {
		return
	}
	root = strings.TrimSpace(root)
	if fi, err := os.Stat(root); err != nil || !fi.IsDir() {
		log.Printf("[nday] 已保存的根目录不可用: %s", root)
		return
	}
	s.ndayMu.Lock()
	s.ndayRoot = root
	s.ndayMu.Unlock()
	if s.ensureNday() != nil {
		s.startNdayBuild(root)
	}
}

// ensureNday opens nday.db on first use. A failed open is remembered so Nday is
// disabled without retrying on every request.
func (s *Server) ensureNday() *ndaylib.Store {
	s.ndayMu.Lock()
	defer s.ndayMu.Unlock()
	if s.nday != nil {
		return s.nday
	}
	if s.ndayInitErr != "" {
		return nil
	}
	st, err := ndaylib.Open(filepath.Join(s.dataDir, "nday", "nday.db"))
	if err != nil {
		s.ndayInitErr = err.Error()
		log.Printf("[nday] 索引库不可用: %v", err)
		return nil
	}
	s.nday = st
	return st
}

// startNdayBuild launches one background sync. Returns false when already
// running or the store is unavailable.
func (s *Server) startNdayBuild(root string) bool {
	s.ndayMu.Lock()
	if s.nday == nil || s.ndayBuild.Running {
		s.ndayMu.Unlock()
		return false
	}
	s.ndayRoot = root
	s.ndayBuild = ndayBuildState{
		Running: true, Phase: "starting", StartedAt: time.Now().Format(time.RFC3339),
	}
	st := s.nday
	s.ndayWG.Add(1)
	s.ndayMu.Unlock()

	go func() {
		defer s.ndayWG.Done()
		err := st.Sync(s.ctx, root, func(p ndaylib.Progress) {
			s.ndayMu.Lock()
			s.ndayBuild.Phase = p.Phase
			s.ndayBuild.Total = p.Total
			s.ndayBuild.Done = p.Done
			s.ndayBuild.Current = p.Current
			if p.Err != "" {
				s.ndayBuild.Error = p.Err
			}
			s.ndayMu.Unlock()
		})
		s.ndayMu.Lock()
		s.ndayBuild.Running = false
		s.ndayBuild.FinishedAt = time.Now().Format(time.RFC3339)
		if err != nil {
			s.ndayBuild.Error = err.Error()
			log.Printf("[nday] 索引构建失败: %v", err)
		} else {
			log.Printf("[nday] 索引构建完成: %s (%d files)", root, s.ndayBuild.Done)
		}
		s.ndayMu.Unlock()
	}()
	return true
}

func (s *Server) ndayStatusSnapshot() ndayStatusResponse {
	s.ndayMu.Lock()
	root := s.ndayRoot
	build := s.ndayBuild
	s.ndayMu.Unlock()
	resp := ndayStatusResponse{Root: root, Build: build}
	resp.NucleiPath, resp.NucleiVersion = s.nucleiInfo()
	resp.NucleiFound = resp.NucleiPath != ""
	if s.m != nil && s.m.pg != nil {
		if _, ok, err := s.m.pg.GetSetting("nday.root"); err == nil && !ok {
			resp.DefaultRoot = ndaylib.DefaultRoot()
		}
	}
	st := s.ensureNday()
	if st == nil {
		resp.Error = "Nday 索引库未初始化"
		return resp
	}
	docs, pocs, err := st.Stats()
	if err != nil {
		resp.Error = err.Error()
		return resp
	}
	resp.Docs, resp.Pocs = docs, pocs
	return resp
}

func (s *Server) ndayStore() *ndaylib.Store {
	return s.ensureNday()
}

func (s *Server) ndayRootPath() string {
	s.ndayMu.Lock()
	defer s.ndayMu.Unlock()
	return s.ndayRoot
}

// nucleiInfo resolves and caches the configured/detected nuclei binary. Version
// probing spawns the binary, so it runs once per settings change.
func (s *Server) nucleiInfo() (path, version string) {
	saved := ""
	if s.m != nil && s.m.pg != nil {
		if v, ok, err := s.m.pg.GetSetting("nday.nuclei"); err == nil && ok {
			saved = v
		}
	}
	s.ndayMu.Lock()
	defer s.ndayMu.Unlock()
	if s.ndayNucleiChecked && s.ndayNucleiSaved == saved {
		return s.ndayNucleiPath, s.ndayNucleiVersion
	}
	path = ndaylib.ResolveNucleiPath(saved)
	version = ""
	if path != "" {
		version = ndaylib.NucleiVersion(path)
	}
	s.ndayNucleiSaved = saved
	s.ndayNucleiPath = path
	s.ndayNucleiVersion = version
	s.ndayNucleiChecked = true
	return path, version
}

func (s *Server) invalidateNucleiCache() {
	s.ndayMu.Lock()
	s.ndayNucleiChecked = false
	s.ndayMu.Unlock()
}
