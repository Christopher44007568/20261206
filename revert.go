package main

import (
	"os"
	"strings"
	"time"
)

func (a *App) Revert(req RevertRequest) (*RevertResponse, bool, error) {
	req.Entry = normalizeEntry(req.Entry)
	req.ChangeID = strings.TrimSpace(req.ChangeID)
	opID := ensureOperationID("REVERT", req.OperationID)
	key := "revert:" + opID
	base := MigrationRecord{
		Kind:        "revert",
		OperationID: opID,
		Entry:       req.Entry,
		Root:        "",
	}
	raw, reused, err := a.Ledger.Do(key, base, func() (any, error) {
		a.mu.Lock()
		defer a.mu.Unlock()

		change, ok := a.changes[req.ChangeID]
		if !ok {
			return nil, &Fault{Code: "change_not_found", Message: "找不到变更记录：" + req.ChangeID}
		}
		if change.Status == "reverted" {
			return nil, &Fault{Code: "change_already_reverted", Message: "该替换已经回退，不能重复回退"}
		}
		content, readErr := os.ReadFile(change.File)
		if readErr != nil {
			return nil, &Fault{Code: "file_read_failed", Message: "无法读取组件文件：" + readErr.Error(), Path: change.RelativeFile}
		}
		edit, reverseErr := reverseEditForChange(string(content), change)
		if reverseErr != nil {
			return nil, reverseErr
		}
		restored, editErr := applyEdits(string(content), []Edit{edit})
		if editErr != nil {
			return nil, editErr
		}
		if writeErr := writeFileAtomic(change.File, restored); writeErr != nil {
			return nil, writeErr
		}
		now := time.Now()
		change.Status = "reverted"
		change.RevertedAt = &now
		change.RevertOperationID = opID
		return &RevertResponse{
			OperationID:  opID,
			Entry:        req.Entry,
			Change:       *change,
			RestoredDecl: change.OriginalDecl,
		}, nil
	})
	if err != nil {
		return nil, reused, err
	}
	response := raw.(*RevertResponse)
	out := *response
	out.Reused = reused
	out.Entry = req.Entry
	return &out, reused, nil
}

type lineSpan struct {
	text  string
	start int
}

func splitLines(content string) []lineSpan {
	lines := []lineSpan{}
	start := 0
	for i := 0; i < len(content); i++ {
		if content[i] == '\n' {
			lines = append(lines, lineSpan{text: content[start:i], start: start})
			start = i + 1
		}
	}
	if start < len(content) {
		lines = append(lines, lineSpan{text: content[start:], start: start})
	}
	return lines
}

func normalizeDeclValue(value string) string {
	value = strings.TrimSpace(value)
	value = strings.TrimSuffix(value, ";")
	return strings.Join(strings.Fields(value), " ")
}

func reverseEditForChange(content string, change *ChangeRecord) (Edit, error) {
	lines := splitLines(content)
	r := change.Replacement

	if r.EditKind == "value" {
		keyword := strings.TrimSpace(r.Value)
		if keyword == "" {
			keyword = r.Property
		}
		mappedKeyword := strings.TrimSpace(r.NewText)
		if edit, ok := findValueKeywordEdit(lines, change.Line, r.Property, mappedKeyword, keyword); ok {
			return edit, nil
		}
		return Edit{}, &Fault{Code: "reverse_target_not_found", Message: "未找到可回退的方向关键词：" + change.ID, Path: change.RelativeFile}
	}

	if edit, ok := findPropertyTokenEdit(lines, change.Line, r.LogicalProperty, r.Property, r.Value); ok {
		return edit, nil
	}
	return Edit{}, &Fault{Code: "reverse_target_not_found", Message: "未找到当前逻辑属性声明：" + change.MigratedDecl, Path: change.RelativeFile}
}

func findPropertyTokenEdit(lines []lineSpan, hintLine int, logical, original, expectedValue string) (Edit, bool) {
	normalizedExpected := normalizeDeclValue(expectedValue)
	tryLine := func(line lineSpan, lineNumber int) (Edit, bool) {
		colon := strings.IndexByte(line.text, ':')
		if colon <= 0 {
			return Edit{}, false
		}
		propPart := line.text[:colon]
		prop := strings.TrimSpace(propPart)
		if !strings.EqualFold(prop, logical) {
			return Edit{}, false
		}
		valuePart := line.text[colon+1:]
		if normalizedExpected != "" && normalizeDeclValue(valuePart) != normalizedExpected {
			return Edit{}, false
		}
		tokenRel := strings.Index(propPart, prop)
		start := line.start + tokenRel
		end := start + len(prop)
		return Edit{Start: start, End: end, Text: original}, true
	}
	if hintLine >= 1 && hintLine <= len(lines) {
		if edit, ok := tryLine(lines[hintLine-1], hintLine); ok {
			return edit, true
		}
	}
	for i, line := range lines {
		if i+1 == hintLine {
			continue
		}
		if edit, ok := tryLine(line, i+1); ok {
			return edit, true
		}
	}
	return Edit{}, false
}

func findValueKeywordEdit(lines []lineSpan, hintLine int, property, mappedKeyword, originalKeyword string) (Edit, bool) {
	tryLine := func(line lineSpan) (Edit, bool) {
		colon := strings.IndexByte(line.text, ':')
		if colon <= 0 {
			return Edit{}, false
		}
		if !strings.EqualFold(strings.TrimSpace(line.text[:colon]), property) {
			return Edit{}, false
		}
		valuePart := line.text[colon+1:]
		idx := findWholeWord(valuePart, mappedKeyword)
		if idx < 0 {
			return Edit{}, false
		}
		start := line.start + colon + 1 + idx
		end := start + len(mappedKeyword)
		return Edit{Start: start, End: end, Text: originalKeyword}, true
	}
	if hintLine >= 1 && hintLine <= len(lines) {
		if edit, ok := tryLine(lines[hintLine-1]); ok {
			return edit, true
		}
	}
	for _, line := range lines {
		if edit, ok := tryLine(line); ok {
			return edit, true
		}
	}
	return Edit{}, false
}

func findWholeWord(s, word string) int {
	if word == "" {
		return -1
	}
	offset := 0
	for {
		idx := strings.Index(s[offset:], word)
		if idx < 0 {
			return -1
		}
		abs := offset + idx
		beforeOK := abs == 0 || !isIdentChar(s[abs-1])
		afterPos := abs + len(word)
		afterOK := afterPos >= len(s) || !isIdentChar(s[afterPos])
		if beforeOK && afterOK {
			return abs
		}
		offset = abs + 1
	}
}

func isIdentChar(c byte) bool {
	return c == '-' || c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}
