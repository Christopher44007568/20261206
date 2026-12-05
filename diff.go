package formdraft

import (
	"crypto/sha256"
	"encoding/hex"
	"time"
)

// ChangeType 是字段级增删改分类。
type ChangeType string

const (
	ChangeUnchanged ChangeType = "unchanged"
	ChangeAdded     ChangeType = "added"
	ChangeRemoved   ChangeType = "removed"
	ChangeModified  ChangeType = "modified"
)

// FieldDiff 是按稳定字段 ID 对齐后的单行差异。
// Current 为 nil 表示该字段仅存在于对端草稿；Other 为 nil 表示仅存在于当前草稿。
type FieldDiff struct {
	FieldID   string     `json:"fieldId"`
	FieldName string     `json:"fieldName"`
	Change    ChangeType `json:"change"`

	Current *Field `json:"current,omitempty"`
	Other   *Field `json:"other,omitempty"`

	CurrentSourceTime time.Time `json:"currentSourceTime,omitempty"`
	OtherSourceTime   time.Time `json:"otherSourceTime,omitempty"`

	// Conflict 为真表示两侧都改动且内容竞争，禁止走“非冲突复制”。
	Conflict bool `json:"conflict"`
	// Copiable 为真表示该行属于可选择性复制的非冲突内容。
	Copiable bool `json:"copiable"`
	// DeletedExternally 为真表示对端草稿已将该字段删除（存在墓碑）。
	DeletedExternally bool `json:"deletedExternally"`
	// NameCollides 为真表示存在同名但 ID 不同的字段，差异器不会合并它们。
	NameCollides bool `json:"nameCollides"`

	Restore RestoreState `json:"restore"`
}

// Report 是一次只读比较的结果。报告本身不持有任何草稿的可变引用。
type Report struct {
	InstanceID  string    `json:"instanceId"`
	RequestID   string    `json:"requestId"`
	GeneratedAt time.Time `json:"generatedAt"`

	BaseVersion  string `json:"baseVersion"`
	OtherVersion string `json:"otherVersion"`

	BaseChecksum  string `json:"baseChecksum"`
	OtherChecksum string `json:"otherChecksum"`
	// Checksum 覆盖报告全部行，供调用方核对报告未被篡改。
	Checksum string `json:"checksum"`

	Rows []FieldDiff `json:"rows"`
}

// Counts 汇总各变更类型行数。
func (r Report) Counts() map[ChangeType]int {
	out := map[ChangeType]int{
		ChangeUnchanged: 0,
		ChangeAdded:     0,
		ChangeRemoved:   0,
		ChangeModified:  0,
	}
	for _, row := range r.Rows {
		out[row.Change]++
	}
	return out
}

// Row 按字段 ID 查找差异行，未找到返回 false。
func (r Report) Row(fieldID string) (FieldDiff, bool) {
	for _, row := range r.Rows {
		if row.FieldID == fieldID {
			return row, true
		}
	}
	return FieldDiff{}, false
}

// Conflicts 返回所有冲突行的字段 ID。
func (r Report) Conflicts() []string {
	var ids []string
	for _, row := range r.Rows {
		if row.Conflict {
			ids = append(ids, row.FieldID)
		}
	}
	return ids
}

// compare 执行纯函数式对齐与分类，绝不修改传入的两份草稿。
func compare(instanceID, requestID string, base, other Draft) Report {
	baseMap := base.FieldMap()
	otherMap := other.FieldMap()
	baseStones := base.TombstoneMap()
	otherStones := other.TombstoneMap()

	nameOwners := map[string]map[string]struct{}{}
	registerName := func(name, id string) {
		if nameOwners[name] == nil {
			nameOwners[name] = map[string]struct{}{}
		}
		nameOwners[name][id] = struct{}{}
	}
	for _, f := range base.Fields {
		registerName(f.Name, f.ID)
	}
	for _, f := range other.Fields {
		registerName(f.Name, f.ID)
	}

	rows := make([]FieldDiff, 0, len(base.Fields)+len(other.Fields))
	emit := func(row FieldDiff) {
		owners := nameOwners[row.FieldName]
		row.NameCollides = len(owners) > 1
		rows = append(rows, row)
	}

	// 先按当前草稿顺序输出，保证展示稳定。
	for _, cur := range base.Fields {
		row := FieldDiff{FieldID: cur.ID, FieldName: cur.Name, Current: ptrField(cur.Clone())}
		row.CurrentSourceTime = cur.SourceTime
		row.Restore = cur.Restore
		if oth, ok := otherMap[cur.ID]; ok {
			othCopy := oth.Clone()
			row.Other = &othCopy
			row.OtherSourceTime = oth.SourceTime
			if cur.Value != oth.Value || cur.Name != oth.Name {
				row.Change = ChangeModified
				row.Conflict = true
			} else {
				row.Change = ChangeUnchanged
			}
			emit(row)
			continue
		}
		// 当前独有：对端已删除或对端从未有过。
		row.Change = ChangeRemoved
		if _, deleted := otherStones[cur.ID]; deleted {
			row.DeletedExternally = true
		}
		emit(row)
	}

	// 再按对端顺序追加对端独有字段。
	for _, oth := range other.Fields {
		if _, seen := baseMap[oth.ID]; seen {
			continue
		}
		row := FieldDiff{
			FieldID:         oth.ID,
			FieldName:       oth.Name,
			Other:           ptrField(oth.Clone()),
			OtherSourceTime: oth.SourceTime,
			Change:          ChangeAdded,
		}
		// 对端字段在当前草稿里有墓碑：不得静默重建，转入待恢复区。
		if _, tombstoned := baseStones[oth.ID]; tombstoned {
			row.Copiable = false
			row.DeletedExternally = true
			row.Restore = RestorePending
		} else {
			row.Copiable = true
		}
		emit(row)
	}

	report := Report{
		InstanceID:    instanceID,
		RequestID:     requestID,
		GeneratedAt:   time.Now().UTC(),
		BaseVersion:   base.Version,
		OtherVersion:  other.Version,
		BaseChecksum:  base.Checksum(),
		OtherChecksum: other.Checksum(),
		Rows:          rows,
	}
	report.Checksum = reportChecksum(report)
	return report
}

func ptrField(f Field) *Field { return &f }

// reportChecksum 对报告行内容做稳定摘要。
func reportChecksum(r Report) string {
	h := sha256.New()
	write := func(s string) { h.Write([]byte(s)); h.Write([]byte{0}) }
	write(r.InstanceID)
	write(r.RequestID)
	write(r.BaseVersion)
	write(r.OtherVersion)
	write(r.BaseChecksum)
	write(r.OtherChecksum)
	for _, row := range r.Rows {
		write(row.FieldID)
		write(string(row.Change))
		if row.Current != nil {
			write(row.Current.Value)
		}
		if row.Other != nil {
			write(row.Other.Value)
		}
		write(string(row.Restore))
	}
	return hex.EncodeToString(h.Sum(nil))
}
