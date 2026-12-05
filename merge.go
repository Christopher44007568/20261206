package formdraft

import "fmt"

// RejectReason 说明某行为何不能复制。
type RejectReason string

const (
	RejectConflict     RejectReason = "conflict_field_both_sides_changed"
	RejectTombstoned   RejectReason = "tombstoned_must_not_silently_recreate"
	RejectNotAdded     RejectReason = "only_new_other_fields_are_copiable"
	RejectUnknownField RejectReason = "field_not_in_report"
)

// RecoveryItem 是待恢复区条目。外部删除字段在这里等待用户显式决定，
// 不会被悄悄塞回表单。
type RecoveryItem struct {
	FieldID   string       `json:"fieldId"`
	FieldName string       `json:"fieldName"`
	Field     Field        `json:"field"`
	State     RestoreState `json:"state"`
	Reason    string       `json:"reason"`
}

// CopyResult 是一次选择性复制的结果。CurrentDraft 是新草稿，
// 调用方若不接收返回值，原草稿完全不变。
type CopyResult struct {
	CurrentDraft Draft                   `json:"currentDraft"`
	CopiedIDs    []string                `json:"copiedIds"`
	Rejected     map[string]RejectReason `json:"rejected,omitempty"`
	Recovery     []RecoveryItem          `json:"recovery"`
}

// CopyNonConflicting 仅复制非冲突内容。
//
// 规则：
//   - 比较本身不会调用本方法，因此 Compare 永远不覆盖当前草稿；
//   - 只接受 Change==added、Copiable==true 的字段（对端新增且当前无墓碑）；
//   - 冲突（两侧都改动）一律拒绝；
//   - 当前草稿存在墓碑的对端字段一律拒绝静默重建；
//   - 被对端删除的当前字段进入待恢复区，而非被自动删除或重建；
//   - 当前草稿已有字段及其来源信息原样保留。
//
// selectedIDs 为空表示复制全部可复制行；否则只复制列出的 ID。
func CopyNonConflicting(base Draft, report Report, selectedIDs []string) CopyResult {
	result := CopyResult{
		CurrentDraft: base.Clone(),
		Rejected:     map[string]RejectReason{},
	}

	wanted := map[string]bool{}
	for _, id := range selectedIDs {
		wanted[id] = true
	}
	selectMode := len(selectedIDs) > 0

	existing := result.CurrentDraft.FieldMap()

	// 先把外部删除字段收入待恢复区（基于报告事实，与是否选中无关）。
	for _, row := range report.Rows {
		if row.Change == ChangeRemoved && row.DeletedExternally && row.Current != nil {
			field := row.Current.Clone()
			field.Restore = RestorePending
			result.Recovery = append(result.Recovery, RecoveryItem{
				FieldID:   field.ID,
				FieldName: field.Name,
				Field:     field,
				State:     RestorePending,
				Reason:    "deleted_in_other_draft_awaiting_user_restore",
			})
		}
	}

	for _, row := range report.Rows {
		if selectMode && !wanted[row.FieldID] {
			continue
		}
		if row.Change != ChangeAdded {
			if row.Conflict {
				// 冲突无论是否显式选择都必须拒绝并留痕。
				result.Rejected[row.FieldID] = RejectConflict
			} else if selectMode && wanted[row.FieldID] {
				result.Rejected[row.FieldID] = RejectNotAdded
			}
			continue
		}
		if row.Conflict {
			result.Rejected[row.FieldID] = RejectConflict
			continue
		}
		if row.DeletedExternally || row.Other == nil {
			result.Rejected[row.FieldID] = RejectTombstoned
			continue
		}
		if _, exists := existing[row.FieldID]; exists {
			// 稳定 ID 已存在则绝不覆盖、不合并。
			result.Rejected[row.FieldID] = RejectNotAdded
			continue
		}

		field := row.Other.Clone()
		// 保留“来自对端”的来源事实，同时标注是复制进入当前草稿。
		field.Source = fmt.Sprintf("%s|copied-from:%s", field.Source, report.OtherVersion)
		result.CurrentDraft.Fields = append(result.CurrentDraft.Fields, field)
		result.CopiedIDs = append(result.CopiedIDs, field.ID)
	}

	// 未匹配到任何报告行的显式选择要给出可核对原因。
	for _, id := range selectedIDs {
		if _, ok := report.Row(id); !ok {
			result.Rejected[id] = RejectUnknownField
		}
	}

	return result
}
