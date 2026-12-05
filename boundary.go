package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

// BoundaryCase 是针对单个字段的一条边界测试数据。
type BoundaryCase struct {
	FieldID string `json:"fieldId"`
	Label   string `json:"label"`
	Name    string `json:"name"`
	Value   any    `json:"value"`
	Expect  string `json:"expect"` // pass | fail
	Reason  string `json:"reason"`
}

// handleBoundary 为可撤销表单预览生成边界数据，便于定位差异。
func handleBoundary(w http.ResponseWriter, r *http.Request) {
	var cfg Config
	if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
		writeErr(w, http.StatusBadRequest, "配置解析失败: "+err.Error())
		return
	}
	if err := validateConfig(cfg); err != nil {
		writeErr(w, http.StatusBadRequest, "配置非法: "+err.Error())
		return
	}
	cases := make([]BoundaryCase, 0, len(cfg.Fields)*4)
	for _, f := range cfg.Fields {
		cases = append(cases, boundaryForField(f)...)
	}
	writeJSON(w, http.StatusOK, map[string]any{"cases": cases})
}

func boundaryForField(f Field) []BoundaryCase {
	mk := func(name string, value any, expect, reason string) BoundaryCase {
		return BoundaryCase{FieldID: f.ID, Label: f.Label, Name: name, Value: value, Expect: expect, Reason: reason}
	}
	var out []BoundaryCase
	v := f.Validation

	if f.Required {
		out = append(out, mk("必填-空值", "", "fail", "必填字段为空应校验失败"))
	}

	switch f.Type {
	case "text", "textarea":
		if v.MinLength != nil {
			n := *v.MinLength
			out = append(out,
				mk("最小长度-1", strings.Repeat("a", max(n-1, 0)), "fail",
					fmt.Sprintf("长度 %d 小于 minLength=%d", max(n-1, 0), n)),
				mk("最小长度", strings.Repeat("a", n), "pass",
					fmt.Sprintf("长度 %d 等于 minLength=%d", n, n)),
			)
		}
		if v.MaxLength != nil {
			n := *v.MaxLength
			out = append(out,
				mk("最大长度", strings.Repeat("a", n), "pass",
					fmt.Sprintf("长度 %d 等于 maxLength=%d", n, n)),
				mk("最大长度+1", strings.Repeat("a", n+1), "fail",
					fmt.Sprintf("长度 %d 超过 maxLength=%d", n+1, n)),
			)
		}
		if v.Pattern != "" {
			out = append(out, mk("正则探针", "@@pattern-probe@@", "fail",
				fmt.Sprintf("探针值应不匹配 pattern=%s", v.Pattern)))
		}
	case "number":
		if v.Min != nil {
			out = append(out,
				mk("最小值-1", *v.Min-1, "fail", fmt.Sprintf("小于 min=%v", *v.Min)),
				mk("最小值", *v.Min, "pass", fmt.Sprintf("等于 min=%v", *v.Min)),
			)
		}
		if v.Max != nil {
			out = append(out,
				mk("最大值", *v.Max, "pass", fmt.Sprintf("等于 max=%v", *v.Max)),
				mk("最大值+1", *v.Max+1, "fail", fmt.Sprintf("超过 max=%v", *v.Max)),
			)
		}
		out = append(out, mk("非数字", "abc", "fail", "数字字段收到非数字输入"))
	case "select":
		if len(f.Options) > 0 {
			out = append(out,
				mk("合法选项", f.Options[0], "pass", "选项在 options 内"),
				mk("非法选项", "@@invalid-option@@", "fail", "选项不在 options 内"),
			)
		}
	case "date":
		out = append(out, mk("非法日期", "2026-13-40", "fail", "月份/日期越界"))
	case "checkbox":
		out = append(out, mk("布尔合法值", true, "pass", "checkbox 接受布尔值"))
	}

	if len(out) == 0 {
		out = append(out, mk("无约束", "任意值", "pass", "该字段无验证规则"))
	}
	return out
}
