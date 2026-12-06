package main

import (
	"sort"
	"unicode/utf8"
)

// previewChanges 按稳定字段顺序产出 原值 -> 新值 的变更清单。
func previewChanges(r *Record, item *TaskItem) []FieldChange {
	changes := []FieldChange{}
	for _, def := range canonicalFields {
		to, ok := item.Changes[def.Key]
		if !ok {
			continue
		}
		from := r.Fields[def.Key]
		if from == to {
			continue
		}
		changes = append(changes, FieldChange{
			Field: def.Key, Label: def.Label,
			From: displayValue(def.Key, from), To: displayValue(def.Key, to),
		})
	}
	// 兼容不在 canonicalFields 中的键（理论上校验会拦截），按 key 排序追加。
	extra := []string{}
	for k := range item.Changes {
		if _, ok := fieldByKey[k]; !ok {
			extra = append(extra, k)
		}
	}
	sort.Strings(extra)
	for _, k := range extra {
		changes = append(changes, FieldChange{Field: k, Label: k, From: r.Fields[k], To: item.Changes[k]})
	}
	return changes
}

// validateItem 对单个目标做逐项校验，返回问题与预演变更。
func validateItem(s *Store, t *BatchTask, bizNo string) ItemValidation {
	item := t.Items[bizNo]
	iv := ItemValidation{
		OwnerType:   OwnerTypeRecord,
		OwnerID:     bizNo,
		BizNo:       bizNo,
		Issues:      []FieldIssue{},
		Changes:     []FieldChange{},
		BaseVersion: item.BaseVersion,
	}
	r, ok := s.records[bizNo]
	if !ok || r.Deleted {
		iv.Valid = false
		iv.Issues = append(iv.Issues, FieldIssue{
			Field: "_object", Code: CodeRecordNotFound,
			Message: "目标记录不存在或已被删除，无法参与批量编辑",
		})
		return iv
	}
	iv.Name = r.Name
	iv.CurrentVersion = r.Version
	if r.Version != item.BaseVersion {
		iv.VersionDrift = true
		iv.Issues = append(iv.Issues, FieldIssue{
			Field: "_version", Code: CodeVersionConflict,
			Message: "记录版本已变化（基线 v" + itoa(item.BaseVersion) + "，当前 v" + itoa(r.Version) + "），请刷新版本后继续原事务",
		})
	}

	for _, def := range canonicalFields {
		to, changed := item.Changes[def.Key]
		if !changed {
			continue
		}
		if to == "" && def.Required {
			iv.Issues = append(iv.Issues, FieldIssue{
				Field: def.Key, Label: def.Label, Code: "required_empty",
				Message: def.Label + "不能为空",
			})
			continue
		}
		switch def.Type {
		case "select":
			if !contains(def.Options, to) {
				iv.Issues = append(iv.Issues, FieldIssue{
					Field: def.Key, Label: def.Label, Code: "enum_invalid",
					Message: def.Label + "取值非法：" + to + "，允许值：" + joinOptions(def.Options),
				})
			}
		case "text":
			if def.MaxLen > 0 && utf8.RuneCountInString(to) > def.MaxLen {
				iv.Issues = append(iv.Issues, FieldIssue{
					Field: def.Key, Label: def.Label, Code: "too_long",
					Message: def.Label + "最长 " + itoa(def.MaxLen) + " 字，当前 " + itoa(utf8.RuneCountInString(to)) + " 字",
				})
			}
		}
		// 业务规则：负责人必须为在职账号。
		if def.Key == "owner" && to != "" && !activeOwners[to] {
			iv.Issues = append(iv.Issues, FieldIssue{
				Field: "owner", Label: def.Label, Code: "owner_inactive",
				Message: "负责人 " + displayValue("owner", to) + " 已是停用账号，请改派在职负责人",
			})
		}
		// 业务规则：已关闭记录不能通过批量编辑直接回退到活动/暂停状态。
		if def.Key == "status" && r.Fields["status"] == "closed" && to != "closed" {
			iv.Issues = append(iv.Issues, FieldIssue{
				Field: "status", Label: def.Label, Code: "illegal_transition",
				Message: "记录已关闭归档，不能通过批量编辑回退为「" + displayValue("status", to) + "」，请走重新开通流程",
			})
		}
	}
	// 未知字段防护。
	for k := range item.Changes {
		if _, ok := fieldByKey[k]; !ok {
			iv.Issues = append(iv.Issues, FieldIssue{
				Field: k, Code: "unknown_field", Message: "未知可编辑字段：" + k,
			})
		}
	}
	iv.Changes = previewChanges(r, item)
	iv.Valid = len(iv.Issues) == 0
	return iv
}

// RunValidation 校验事务内全部目标并生成预演报告（不写任何业务数据）。
func RunValidation(s *Store, t *BatchTask) *ValidationReport {
	report := &ValidationReport{
		ReportID:    s.nextReportID(),
		GeneratedAt: nowStamp(),
		Total:       len(t.ItemOrder),
		Items:       []ItemValidation{},
	}
	prevByBiz := map[string]ItemValidation{}
	if t.Report != nil {
		for _, it := range t.Report.Items {
			prevByBiz[it.BizNo] = it
		}
	}
	for _, bizNo := range t.ItemOrder {
		old := prevByBiz[bizNo]
		iv := validateItem(s, t, bizNo)
		if !iv.Valid {
			report.InvalidCount++
		} else {
			report.ValidCount++
			if old.BizNo != "" && !old.Valid {
				iv.FixedThisRound = true
			}
		}
		report.Items = append(report.Items, iv)
	}
	report.AllValid = report.InvalidCount == 0
	return report
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func joinOptions(opts []string) string {
	out := ""
	for i, o := range opts {
		if i > 0 {
			out += " / "
		}
		out += displayValue("", o)
	}
	return out
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
