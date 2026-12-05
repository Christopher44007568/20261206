package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
)

// DiffEntry 描述两个配置之间的一条可识别差异。
type DiffEntry struct {
	Scope  string `json:"scope"`  // layout | field | rule
	Key    string `json:"key"`    // 字段/规则 id 或布局项
	Kind   string `json:"kind"`   // added | removed | changed
	Detail string `json:"detail"` // 人类可读描述
}

// handleDiff 比较当前草稿与历史版本，恢复前供用户确认。
func handleDiff(w http.ResponseWriter, r *http.Request) {
	var body struct {
		A Config `json:"a"` // 当前草稿
		B Config `json:"b"` // 目标版本
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体非法: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": diffConfigs(body.A, body.B)})
}

func diffConfigs(a, b Config) []DiffEntry {
	var out []DiffEntry

	if !reflect.DeepEqual(a.Layout, b.Layout) {
		out = append(out, DiffEntry{
			Scope: "layout", Key: "layout", Kind: "changed",
			Detail: fmt.Sprintf("布局: 列数 %d→%d, 间距 %d→%d, 标签位置 %s→%s",
				a.Layout.Columns, b.Layout.Columns, a.Layout.Gap, b.Layout.Gap,
				a.Layout.LabelAlign, b.Layout.LabelAlign),
		})
	}

	aFields := map[string]Field{}
	for _, f := range a.Fields {
		aFields[f.ID] = f
	}
	bFields := map[string]Field{}
	for _, f := range b.Fields {
		bFields[f.ID] = f
	}
	for id, bf := range bFields {
		af, ok := aFields[id]
		if !ok {
			out = append(out, DiffEntry{Scope: "field", Key: id, Kind: "added",
				Detail: fmt.Sprintf("新增字段「%s」(%s)", bf.Label, bf.Type)})
			continue
		}
		if !reflect.DeepEqual(af, bf) {
			out = append(out, DiffEntry{Scope: "field", Key: id, Kind: "changed",
				Detail: fmt.Sprintf("字段「%s」配置变化: %s", bf.Label, fieldDelta(af, bf))})
		}
	}
	for id, af := range aFields {
		if _, ok := bFields[id]; !ok {
			out = append(out, DiffEntry{Scope: "field", Key: id, Kind: "removed",
				Detail: fmt.Sprintf("移除字段「%s」(%s)", af.Label, af.Type)})
		}
	}

	aRules := map[string]Rule{}
	for _, ru := range a.Rules {
		aRules[ru.ID] = ru
	}
	bRules := map[string]Rule{}
	for _, ru := range b.Rules {
		bRules[ru.ID] = ru
	}
	for id, br := range bRules {
		ar, ok := aRules[id]
		if !ok {
			out = append(out, DiffEntry{Scope: "rule", Key: id, Kind: "added",
				Detail: fmt.Sprintf("新增规则「%s」", br.Name)})
			continue
		}
		if !reflect.DeepEqual(ar, br) {
			out = append(out, DiffEntry{Scope: "rule", Key: id, Kind: "changed",
				Detail: fmt.Sprintf("规则「%s」变化(active: %v→%v)", br.Name, ar.Active, br.Active)})
		}
	}
	for id, ar := range aRules {
		if _, ok := bRules[id]; !ok {
			out = append(out, DiffEntry{Scope: "rule", Key: id, Kind: "removed",
				Detail: fmt.Sprintf("移除规则「%s」", ar.Name)})
		}
	}
	return out
}

func fieldDelta(a, b Field) string {
	var parts []string
	if a.Label != b.Label {
		parts = append(parts, fmt.Sprintf("label %q→%q", a.Label, b.Label))
	}
	if a.Type != b.Type {
		parts = append(parts, fmt.Sprintf("type %s→%s", a.Type, b.Type))
	}
	if a.Required != b.Required {
		parts = append(parts, fmt.Sprintf("required %v→%v", a.Required, b.Required))
	}
	if !reflect.DeepEqual(a.Validation, b.Validation) {
		parts = append(parts, "validation 变化")
	}
	if !reflect.DeepEqual(a.Options, b.Options) {
		parts = append(parts, "options 变化")
	}
	if len(parts) == 0 {
		return "属性变化"
	}
	return fmt.Sprintf("%s", joinParts(parts))
}

func joinParts(parts []string) string {
	s := ""
	for i, p := range parts {
		if i > 0 {
			s += "; "
		}
		s += p
	}
	return s
}
