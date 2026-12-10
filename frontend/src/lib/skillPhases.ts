// 阶段键与显示名。与后端 agent/phase_skills.go 的 PhaseSkillLabels 保持一致。
export const PHASE_FILTERS = [
  { key: "", label: "全部" },
  { key: "recon", label: "信息收集" },
  { key: "vuln_test", label: "漏洞测试" },
  { key: "exploit", label: "漏洞利用" },
  { key: "privesc", label: "权限提升" },
  { key: "lateral", label: "横向移动" },
  { key: "cleanup", label: "痕迹清理" },
  { key: "shared", label: "通用" },
] as const;

const LABELS: Record<string, string> = Object.fromEntries(
  PHASE_FILTERS.filter((p) => p.key).map((p) => [p.key, p.label]),
);

/** 阶段键 → 中文名;未知键原样返回。 */
export function phaseLabel(key: string): string {
  return LABELS[key] ?? key;
}
