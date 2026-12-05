package formdraft

import "errors"

var (
	// ErrNotInRecovery 表示字段不在待恢复区。
	ErrNotInRecovery = errors.New("field is not in the recovery area")
	// ErrAlreadyExists 表示字段已在草稿中，不能重复恢复。
	ErrAlreadyExists = errors.New("field already exists in the draft")
)

// RestoreFromRecovery 由用户显式恢复字段：状态标记为 restored 并放回草稿。
// 不会对其他字段做任何隐式操作。
func RestoreFromRecovery(draft Draft, items []RecoveryItem, fieldID string) (Draft, []RecoveryItem, error) {
	next := draft.Clone()
	remaining := make([]RecoveryItem, 0, len(items))
	var target *RecoveryItem
	for i := range items {
		if items[i].FieldID == fieldID {
			target = &items[i]
		} else {
			remaining = append(remaining, items[i])
		}
	}
	if target == nil {
		return draft, items, ErrNotInRecovery
	}
	if _, exists := next.FieldMap()[fieldID]; exists {
		return draft, items, ErrAlreadyExists
	}
	field := target.Field.Clone()
	field.Restore = RestoreRestored
	next.Fields = append(next.Fields, field)
	return next, remaining, nil
}

// ConfirmDeletion 由用户显式确认删除：写入/保留墓碑并从待恢复区移除。
func ConfirmDeletion(draft Draft, items []RecoveryItem, fieldID string) (Draft, []RecoveryItem, error) {
	next := draft.Clone()
	remaining := make([]RecoveryItem, 0, len(items))
	var target *RecoveryItem
	for i := range items {
		if items[i].FieldID == fieldID {
			target = &items[i]
		} else {
			remaining = append(remaining, items[i])
		}
	}
	if target == nil {
		return draft, items, ErrNotInRecovery
	}

	// 若草稿里仍带该字段，确认删除时才真正移除。
	kept := make([]Field, 0, len(next.Fields))
	for _, f := range next.Fields {
		if f.ID != fieldID {
			kept = append(kept, f)
		}
	}
	next.Fields = kept

	hasStone := false
	for _, t := range next.Tombstones {
		if t.FieldID == fieldID {
			hasStone = true
			break
		}
	}
	if !hasStone {
		next.Tombstones = append(next.Tombstones, Tombstone{
			FieldID:    target.FieldID,
			FieldName:  target.FieldName,
			DeletedAt:  target.Field.SourceTime,
			Source:     target.Field.Source,
			SourceTime: target.Field.SourceTime,
		})
	}
	return next, remaining, nil
}
