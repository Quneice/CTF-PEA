package desktop

import (
	"embed"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// skillsFS 内嵌仓库根的 skills/ 目录(上游磁盘加载的技能资源)。
// 桌面版首启解压到数据目录,经 SkillDir 语义供 server 加载。
//
//go:embed all:skills
var skillsFS embed.FS

// skillsVersion 解压版本标记;上游 skills 内容变更时应递增,触发重解压。
// v0.3.32-hack-skills: 并入 yaklang/hack-skills 的 103 个安全技能。
const skillsVersion = "v0.3.32-hack-skills"

// EnsureSkills 把内嵌 skills 解压到 extractDir(若未解压或版本变化),返回目录。
// 幂等:已解压且版本一致时不重复写盘。
func EnsureSkills(extractDir string) (string, error) {
	marker := filepath.Join(extractDir, ".extracted-"+skillsVersion)

	if st, err := os.Stat(marker); err == nil && !st.IsDir() {
		// 版本标记存在 → 已是当前版本,跳过。
		return extractDir, nil
	}

	entries, err := skillsFS.ReadDir("skills")
	if err != nil {
		return "", fmt.Errorf("读取内嵌 skills: %w", err)
	}
	for _, e := range entries {
		if err := extractEmbedEntry("skills/"+e.Name(), filepath.Join(extractDir, e.Name())); err != nil {
			return "", err
		}
	}
	if err := os.MkdirAll(extractDir, 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(marker, []byte(skillsVersion), 0o644); err != nil {
		return "", err
	}
	return extractDir, nil
}

// extractEmbedEntry 递归拷贝 embed.FS 条目到磁盘。
func extractEmbedEntry(fsPath, diskPath string) error {
	entries, err := skillsFS.ReadDir(fsPath)
	if err != nil {
		// 非目录 → 当文件处理(embed.FS 无 Stat,以 ReadDir 失败判定文件)
		return extractEmbedFile(fsPath, diskPath)
	}
	if err := os.MkdirAll(diskPath, 0o755); err != nil {
		return err
	}
	for _, e := range entries {
		if err := extractEmbedEntry(fsPath+"/"+e.Name(), filepath.Join(diskPath, e.Name())); err != nil {
			return err
		}
	}
	return nil
}

// extractEmbedFile 拷贝单个内嵌文件到磁盘。
func extractEmbedFile(fsPath, diskPath string) error {
	src, err := skillsFS.Open(fsPath)
	if err != nil {
		return err
	}
	defer src.Close()
	if err := os.MkdirAll(filepath.Dir(diskPath), 0o755); err != nil {
		return err
	}
	dst, err := os.Create(diskPath)
	if err != nil {
		return err
	}
	defer dst.Close()
	if _, err := io.Copy(dst, src); err != nil {
		return err
	}
	return nil
}

// SkillsVersionMarkerName 供 boot 层构造标记文件名(与 EnsureSkills 内部一致)。
func SkillsVersionMarkerName() string {
	return ".extracted-" + strings.TrimPrefix(skillsVersion, "")
}
