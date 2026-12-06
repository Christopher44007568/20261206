package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

var skipDirs = map[string]bool{
	".git": true, "node_modules": true, "artifacts": true,
	"dist": true, "build": true, ".cache": true, ".codex": true,
}

var styleExtensions = map[string]string{
	".css": "css", ".scss": "scss", ".less": "less",
	".html": "html", ".htm": "html", ".vue": "vue",
}

func DefaultRoot() string {
	if root := strings.TrimSpace(os.Getenv("CSS_PREVIEW_ROOT")); root != "" {
		return root
	}
	if _, err := os.Stat("components"); err == nil {
		return "components"
	}
	return "."
}

func ScanDirectory(root string) (*ScanReport, error) {
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return nil, &Fault{Code: "invalid_root", Message: "无法解析扫描目录：" + err.Error()}
	}
	info, err := os.Stat(absRoot)
	if err != nil {
		return nil, &Fault{Code: "root_not_found", Message: "扫描目录不存在：" + absRoot}
	}
	if !info.IsDir() {
		return nil, &Fault{Code: "root_not_directory", Message: "扫描目标必须是目录：" + absRoot}
	}

	report := &ScanReport{Root: absRoot, ScannedAt: time.Now(), Warnings: []string{}}
	fileEntries := []ScannedFile{}
	allReplacements := []Replacement{}

	walkErr := filepath.WalkDir(absRoot, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			report.Warnings = append(report.Warnings, "跳过不可读路径 "+path+": "+walkErr.Error())
			return nil
		}
		if entry.IsDir() {
			if skipDirs[entry.Name()] && path != absRoot {
				return filepath.SkipDir
			}
			return nil
		}
		lang, ok := styleExtensions[strings.ToLower(filepath.Ext(path))]
		if !ok {
			return nil
		}
		data, readErr := os.ReadFile(path)
		if readErr != nil {
			report.Warnings = append(report.Warnings, "无法读取 "+path+": "+readErr.Error())
			return nil
		}
		if len(data) > 1024*1024 {
			report.Warnings = append(report.Warnings, "文件超过 1 MB，已跳过："+path)
			return nil
		}
		rel, _ := filepath.Rel(absRoot, path)
		content := string(data)
		blocks := styleBlocksForFile(lang, content)
		fileReps := []Replacement{}
		for _, block := range blocks {
			reps := parseStyleBlock(rel, block)
			fileReps = append(fileReps, reps...)
		}
		for i := range fileReps {
			fileReps[i].ID = fmt.Sprintf("R-%04d", len(allReplacements)+i+1)
			fileReps[i].File = path
		}
		edits := make([]Edit, 0, len(fileReps))
		for _, r := range fileReps {
			edits = append(edits, replacementEdit(r))
		}
		migrated, editErr := applyEdits(content, edits)
		if editErr != nil {
			return editErr
		}
		sum := sha256.Sum256(data)
		scannedFile := ScannedFile{
			Path:            path,
			Relative:        filepath.ToSlash(rel),
			Language:        lang,
			Size:            len(data),
			SHA256:          hex.EncodeToString(sum[:]),
			Content:         content,
			MigratedContent: migrated,
			Replacements:    fileReps,
		}
		fileEntries = append(fileEntries, scannedFile)
		allReplacements = append(allReplacements, fileReps...)
		if warning := shorthandWarning(content, rel); warning != "" {
			report.Warnings = append(report.Warnings, warning)
		}
		return nil
	})
	if walkErr != nil {
		return nil, walkErr
	}

	sort.Slice(fileEntries, func(i, j int) bool { return fileEntries[i].Relative < fileEntries[j].Relative })
	sort.Slice(allReplacements, func(i, j int) bool {
		if allReplacements[i].RelativeFile != allReplacements[j].RelativeFile {
			return allReplacements[i].RelativeFile < allReplacements[j].RelativeFile
		}
		return pickOffset(&allReplacements[i]) < pickOffset(&allReplacements[j])
	})
	report.Files = fileEntries
	report.Replacements = allReplacements
	report.Summary = summarize(report)
	return report, nil
}

func styleBlocksForFile(lang, content string) []styleBlock {
	if lang == "css" || lang == "scss" || lang == "less" {
		return []styleBlock{{Index: 0, Language: lang, Content: content, Offset: 0, StartLine: 1}}
	}
	return extractStyleBlocks(content)
}

func extractStyleBlocks(content string) []styleBlock {
	lower := strings.ToLower(content)
	blocks := []styleBlock{}
	search := 0
	for {
		tag := strings.Index(lower[search:], "<style")
		if tag < 0 {
			break
		}
		tagStart := search + tag
		afterName := tagStart + len("<style")
		if afterName >= len(content) || (!isCSSSpace(content[afterName]) && content[afterName] != '>') {
			search = afterName
			continue
		}
		gtRel := strings.IndexByte(content[afterName:], '>')
		if gtRel < 0 {
			break
		}
		contentStart := afterName + gtRel + 1
		closeRel := strings.Index(strings.ToLower(content[contentStart:]), "</style")
		if closeRel < 0 {
			break
		}
		contentEnd := contentStart + closeRel
		blocks = append(blocks, styleBlock{
			Index:     len(blocks),
			Language:  "html-style",
			Content:   content[contentStart:contentEnd],
			Offset:    contentStart,
			StartLine: strings.Count(content[:contentStart], "\n") + 1,
		})
		search = contentEnd + len("</style")
	}
	return blocks
}

func isCSSSpace(c byte) bool {
	return c == ' ' || c == '\t' || c == '\r' || c == '\n'
}

func shorthandWarning(content, rel string) string {
	lines := strings.Split(content, "\n")
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "/*") || strings.HasPrefix(trimmed, "*") {
			continue
		}
		lower := strings.ToLower(trimmed)
		if strings.HasPrefix(lower, "margin:") || strings.HasPrefix(lower, "padding:") || strings.HasPrefix(lower, "border:") {
			return fmt.Sprintf("%s:%d 含物理简写；本器只自动迁移方向长属性，简写请结合值顺序人工确认", rel, i+1)
		}
	}
	return ""
}

func summarize(report *ScanReport) ScanSummary {
	s := ScanSummary{Files: len(report.Files), Replacements: len(report.Replacements)}
	for _, r := range report.Replacements {
		if r.EditKind == "value" {
			s.ValueEdits++
		} else {
			s.PropertyEdits++
		}
		if r.Axis == "inline-start" {
			s.StartMappings++
		}
		if r.Axis == "inline-end" {
			s.EndMappings++
		}
		if r.Family == "border" || r.Family == "border-radius" {
			s.BorderMappings++
		}
	}
	return s
}

func FindReplacements(report *ScanReport, ids []string) ([]Replacement, error) {
	wanted := make(map[string]bool, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id != "" {
			wanted[id] = true
		}
	}
	if len(wanted) == 0 {
		return nil, &Fault{Code: "no_selection", Message: "请至少选择一条替换"}
	}
	found := []Replacement{}
	for _, r := range report.Replacements {
		if wanted[r.ID] {
			found = append(found, r)
			delete(wanted, r.ID)
		}
	}
	if len(wanted) > 0 {
		missing := make([]string, 0, len(wanted))
		for id := range wanted {
			missing = append(missing, id)
		}
		sort.Strings(missing)
		return nil, &Fault{Code: "replacement_not_found", Message: "部分替换已不存在或扫描结果已过期：" + strings.Join(missing, ", ")}
	}
	return found, nil
}
