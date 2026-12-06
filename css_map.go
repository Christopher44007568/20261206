package main

import (
	"strings"
)

// mapPhysicalProperty 返回物理属性对应的逻辑属性。
// 仅处理默认水平书写模式下的 inline 方向；块轴 top/bottom 保持不变。
func mapPhysicalProperty(name string) (logical, family, axis, rule string, ok bool) {
	key := strings.ToLower(strings.TrimSpace(name))
	switch key {
	case "margin-left":
		return "margin-inline-start", "margin", "inline-start", "margin-left → margin-inline-start", true
	case "margin-right":
		return "margin-inline-end", "margin", "inline-end", "margin-right → margin-inline-end", true
	case "padding-left":
		return "padding-inline-start", "padding", "inline-start", "padding-left → padding-inline-start", true
	case "padding-right":
		return "padding-inline-end", "padding", "inline-end", "padding-right → padding-inline-end", true
	case "border-left":
		return "border-inline-start", "border", "inline-start", "border-left → border-inline-start", true
	case "border-right":
		return "border-inline-end", "border", "inline-end", "border-right → border-inline-end", true
	case "border-left-width":
		return "border-inline-start-width", "border", "inline-start", "border-left-width → border-inline-start-width", true
	case "border-right-width":
		return "border-inline-end-width", "border", "inline-end", "border-right-width → border-inline-end-width", true
	case "border-left-style":
		return "border-inline-start-style", "border", "inline-start", "border-left-style → border-inline-start-style", true
	case "border-right-style":
		return "border-inline-end-style", "border", "inline-end", "border-right-style → border-inline-end-style", true
	case "border-left-color":
		return "border-inline-start-color", "border", "inline-start", "border-left-color → border-inline-start-color", true
	case "border-right-color":
		return "border-inline-end-color", "border", "inline-end", "border-right-color → border-inline-end-color", true
	case "left":
		return "inset-inline-start", "position", "inline-start", "left → inset-inline-start", true
	case "right":
		return "inset-inline-end", "position", "inline-end", "right → inset-inline-end", true
	}

	if strings.HasPrefix(key, "border-left-") {
		suffix := strings.TrimPrefix(key, "border-left-")
		return "border-inline-start-" + suffix, "border", "inline-start", key + " → border-inline-start-" + suffix, true
	}
	if strings.HasPrefix(key, "border-right-") {
		suffix := strings.TrimPrefix(key, "border-right-")
		return "border-inline-end-" + suffix, "border", "inline-end", key + " → border-inline-end-" + suffix, true
	}

	cornerMap := map[string]string{
		"border-top-left-radius":     "border-start-start-radius",
		"border-top-right-radius":    "border-start-end-radius",
		"border-bottom-left-radius":  "border-end-start-radius",
		"border-bottom-right-radius": "border-end-end-radius",
	}
	if logical, ok := cornerMap[key]; ok {
		return logical, "border-radius", strings.Split(logical, "-")[1], key + " → " + logical, true
	}
	return "", "", "", "", false
}

// mapPhysicalValue 处理属性值中的方向关键词。
// 返回替换后的完整值以及需要替换的关键词区间（相对于 value 原始文本）。
func mapPhysicalValue(property, value string) (string, []Edit, string, bool) {
	prop := strings.ToLower(strings.TrimSpace(property))
	trimmed := strings.TrimSpace(value)
	replacements := []Edit{}
	mapped := trimmed
	rule := ""

	switch prop {
	case "text-align":
		switch strings.ToLower(trimmed) {
		case "left":
			mapped = "start"
			replacements = append(replacements, Edit{Start: valueKeywordStart(value, trimmed, "left"), End: valueKeywordEnd(value, trimmed, "left"), Text: "start"})
			rule = "text-align: left → text-align: start"
		case "right":
			mapped = "end"
			replacements = append(replacements, Edit{Start: valueKeywordStart(value, trimmed, "right"), End: valueKeywordEnd(value, trimmed, "right"), Text: "end"})
			rule = "text-align: right → text-align: end"
		}
	case "float":
		switch strings.ToLower(trimmed) {
		case "left":
			mapped = "inline-start"
			replacements = append(replacements, Edit{Start: valueKeywordStart(value, trimmed, "left"), End: valueKeywordEnd(value, trimmed, "left"), Text: "inline-start"})
			rule = "float: left → float: inline-start"
		case "right":
			mapped = "inline-end"
			replacements = append(replacements, Edit{Start: valueKeywordStart(value, trimmed, "right"), End: valueKeywordEnd(value, trimmed, "right"), Text: "inline-end"})
			rule = "float: right → float: inline-end"
		}
	case "clear":
		switch strings.ToLower(trimmed) {
		case "left":
			mapped = "inline-start"
			replacements = append(replacements, Edit{Start: valueKeywordStart(value, trimmed, "left"), End: valueKeywordEnd(value, trimmed, "left"), Text: "inline-start"})
			rule = "clear: left → clear: inline-start"
		case "right":
			mapped = "inline-end"
			replacements = append(replacements, Edit{Start: valueKeywordStart(value, trimmed, "right"), End: valueKeywordEnd(value, trimmed, "right"), Text: "inline-end"})
			rule = "clear: right → clear: inline-end"
		}
	}
	if rule == "" {
		return value, nil, "", false
	}
	return mapped, replacements, rule, true
}

func valueKeywordStart(raw, trimmed, keyword string) int {
	leading := len(raw) - len(strings.TrimLeft(raw, " \t\r\n"))
	return leading
}

func valueKeywordEnd(raw, trimmed, keyword string) int {
	leading := len(raw) - len(strings.TrimLeft(raw, " \t\r\n"))
	return leading + len(keyword)
}

func layoutNote(family, axis string) string {
	switch axis {
	case "inline-start":
		return "LTR 中映射到物理左侧；RTL 中映射到物理右侧，需重新测量起点偏移。"
	case "inline-end":
		return "LTR 中映射到物理右侧；RTL 中映射到物理左侧，需重新测量终点偏移。"
	default:
		return "按书写模式的起止边映射，切换方向后应复核几何位置。"
	}
}
