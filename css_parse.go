package main

import (
	"strings"
)

type styleBlock struct {
	Index     int
	Language  string
	Content   string
	Offset    int
	StartLine int
}

type cssParser struct {
	src     string
	pos     int
	block   styleBlock
	rawReps []Replacement
}

func parseStyleBlock(rel string, block styleBlock) []Replacement {
	p := &cssParser{src: block.Content, block: block}
	p.parseBody("")
	for i := range p.rawReps {
		p.rawReps[i].RelativeFile = rel
		p.rawReps[i].StyleBlock = block.Index
	}
	return p.rawReps
}

func pickOffset(r *Replacement) int {
	if r.EditKind == "value" {
		return r.ValueStart
	}
	return r.PropertyStart
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func (p *cssParser) parseBody(selector string) {
	for {
		p.skipTrivia()
		if p.pos >= len(p.src) {
			return
		}
		if p.src[p.pos] == '}' {
			p.pos++
			return
		}
		start, prelude, terminator, termPos := p.readPrelude()
		if terminator == 0 {
			return
		}
		switch terminator {
		case ';':
			p.parseDeclaration(start, prelude, selector)
			p.pos = termPos + 1
		case '}':
			p.parseDeclaration(start, prelude, selector)
			p.pos = termPos
			return
		case '{':
			nextSelector := strings.TrimSpace(prelude)
			p.pos = termPos + 1
			p.parseBody(nextSelector)
		}
	}
}

func (p *cssParser) skipTrivia() {
	for p.pos < len(p.src) {
		c := p.src[p.pos]
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			p.pos++
			continue
		}
		if strings.HasPrefix(p.src[p.pos:], "/*") {
			end := strings.Index(p.src[p.pos+2:], "*/")
			if end < 0 {
				p.pos = len(p.src)
			} else {
				p.pos += 2 + end + 2
			}
			continue
		}
		return
	}
}

func (p *cssParser) readPrelude() (int, string, byte, int) {
	start := p.pos
	for p.pos < len(p.src) {
		c := p.src[p.pos]
		if c == '"' || c == '\'' {
			quote := c
			p.pos++
			for p.pos < len(p.src) {
				if p.src[p.pos] == '\\' {
					p.pos += 2
					continue
				}
				if p.src[p.pos] == quote {
					p.pos++
					break
				}
				p.pos++
			}
			continue
		}
		if strings.HasPrefix(p.src[p.pos:], "/*") {
			end := strings.Index(p.src[p.pos+2:], "*/")
			if end < 0 {
				p.pos = len(p.src)
				break
			}
			p.pos += 2 + end + 2
			continue
		}
		if c == '{' || c == ';' || c == '}' {
			return start, p.src[start:p.pos], c, p.pos
		}
		p.pos++
	}
	return start, p.src[start:], 0, p.pos
}

func (p *cssParser) parseDeclaration(start int, raw, selector string) {
	colon := strings.IndexByte(raw, ':')
	if colon <= 0 {
		return
	}
	nameRaw := raw[:colon]
	name := strings.TrimSpace(nameRaw)
	if name == "" || strings.ContainsAny(name, "{}") {
		return
	}
	colonAbs := start + colon
	propStart := start
	propEnd := propStart + len(name)
	valueRaw := raw[colon+1:]
	value := strings.TrimSpace(valueRaw)
	if value == "" {
		return
	}

	if logical, family, axis, rule, ok := mapPhysicalProperty(name); ok {
		r := Replacement{
			Selector:        compactSelector(selector),
			Property:        name,
			LogicalProperty: logical,
			Value:           value,
			EditKind:        "property",
			Family:          family,
			Axis:            axis,
			MappingRule:     rule,
			LayoutNote:      layoutNote(family, axis),
			Line:            p.block.StartLine + lineNumber(p.src, propStart) - 1,
			Column:          columnNumber(p.src, propStart),
			PropertyStart:   p.block.Offset + propStart,
			PropertyEnd:     p.block.Offset + propEnd,
			NewText:         logical,
			OriginalDecl:    name + ": " + value + ";",
			MigratedDecl:    logical + ": " + value + ";",
		}
		p.rawReps = append(p.rawReps, r)
		return
	}

	mappedValue, edits, rule, ok := mapPhysicalValue(name, valueRaw)
	if !ok || len(edits) == 0 {
		return
	}
	e := edits[0]
	valueLocalStart := start + colon + 1 + e.Start
	valueLocalEnd := start + colon + 1 + e.End
	r := Replacement{
		Selector:        compactSelector(selector),
		Property:        name,
		LogicalProperty: name,
		Value:           value,
		EditKind:        "value",
		Family:          "alignment",
		Axis:            "inline-axis",
		MappingRule:     rule,
		LayoutNote:      "方向关键词会随书写方向解释；切换 LTR/RTL 后应核对文本或浮动位置。",
		Line:            p.block.StartLine + lineNumber(p.src, valueLocalStart) - 1,
		Column:          columnNumber(p.src, valueLocalStart),
		PropertyStart:   p.block.Offset + start,
		PropertyEnd:     p.block.Offset + colonAbs + 1,
		ValueStart:      p.block.Offset + valueLocalStart,
		ValueEnd:        p.block.Offset + valueLocalEnd,
		NewText:         e.Text,
		OriginalDecl:    name + ": " + value + ";",
		MigratedDecl:    name + ": " + mappedValue + ";",
	}
	p.rawReps = append(p.rawReps, r)
}

func lineNumber(content string, offset int) int {
	if offset > len(content) {
		offset = len(content)
	}
	return strings.Count(content[:offset], "\n") + 1
}

func columnNumber(content string, offset int) int {
	if offset > len(content) {
		offset = len(content)
	}
	lineStart := strings.LastIndex(content[:offset], "\n")
	return offset - lineStart
}

func compactSelector(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	s = strings.TrimSpace(s)
	if len(s) > 240 {
		s = s[:237] + "..."
	}
	return s
}

func replacementEdit(r Replacement) Edit {
	if r.EditKind == "value" {
		return Edit{Start: r.ValueStart, End: r.ValueEnd, Text: r.NewText}
	}
	return Edit{Start: r.PropertyStart, End: r.PropertyEnd, Text: r.NewText}
}

func applyEdits(content string, edits []Edit) (string, error) {
	if len(edits) == 0 {
		return content, nil
	}
	sorted := append([]Edit(nil), edits...)
	for i := 0; i < len(sorted); i++ {
		for j := i + 1; j < len(sorted); j++ {
			if sorted[j].Start < sorted[i].Start {
				sorted[i], sorted[j] = sorted[j], sorted[i]
			}
		}
	}
	var b strings.Builder
	last := 0
	for _, e := range sorted {
		if e.Start < last || e.End > len(content) || e.Start > e.End {
			return "", &Fault{Code: "invalid_edit_range", Message: "替换区间与当前文件不一致，已停止写入"}
		}
		b.WriteString(content[last:e.Start])
		b.WriteString(e.Text)
		last = e.End
	}
	b.WriteString(content[last:])
	return b.String(), nil
}
