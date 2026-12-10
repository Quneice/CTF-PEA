package server

import (
	"log"
	"sync"
)

var ctfSkillSeedMu sync.Mutex

// CTF skills bundled from Claude Code (desktop/skills). They are enabled once
// for the agents that actually do challenge work; users can toggle them off in
// the Agent UI afterwards and this seed will not re-enable them.
var ctfSkillNames = []string{
	"solve-challenge",
	"ctf-web",
	"ctf-pwn",
	"ctf-reverse",
	"ctf-crypto",
	"ctf-forensics",
	"ctf-misc",
	"ctf-osint",
	"ctf-malware",
	"ctf-ai-ml",
	"ctf-writeup",
	"ctf-similar-search",
}

var ctfSkillAgentKeys = []string{"auto", "worker", "planner", "pentest", "mainagent"}

const settingCtfSkillsSeed = "ctf_skills_seed_v1"

// seedCtfSkills enables the bundled CTF skills for the working agents once.
func (s *Server) seedCtfSkills() {
	if s.m == nil || s.m.pg == nil {
		return
	}
	ctfSkillSeedMu.Lock()
	defer ctfSkillSeedMu.Unlock()
	if v, _, _ := s.m.pg.GetSetting(settingCtfSkillsSeed); v == "true" {
		return
	}
	for _, key := range ctfSkillAgentKeys {
		agent, err := s.m.pg.GetAgentByKey(key)
		if err != nil || agent == nil {
			continue
		}
		for _, skill := range ctfSkillNames {
			if err := s.m.pg.ToggleSkillVisibility(agent.ID, skill, true); err != nil {
				log.Printf("[skill] seed %s → %s 失败: %v", skill, key, err)
			}
		}
	}
	if err := s.m.pg.SetSetting(settingCtfSkillsSeed, "true"); err != nil {
		log.Printf("[skill] 保存 CTF skill seed 标记失败: %v", err)
	}
}
