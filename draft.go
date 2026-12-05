package formdraft

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"time"
)

// Draft 是一版表单草稿快照。Fields 以 ID 为准对齐，
// Tombstones 记录外部已删除字段，阻止静默重建。
type Draft struct {
	Version    string      `json:"version"`
	UpdatedAt  time.Time   `json:"updatedAt"`
	Fields     []Field     `json:"fields"`
	Tombstones []Tombstone `json:"tombstones,omitempty"`
}

// FieldMap 返回字段 ID 到字段的映射（基于当前内容构建，不持有内部状态）。
func (d Draft) FieldMap() map[string]Field {
	out := make(map[string]Field, len(d.Fields))
	for _, f := range d.Fields {
		out[f.ID] = f
	}
	return out
}

// TombstoneMap 返回墓碑字段 ID 集合映射。
func (d Draft) TombstoneMap() map[string]Tombstone {
	out := make(map[string]Tombstone, len(d.Tombstones))
	for _, t := range d.Tombstones {
		out[t.FieldID] = t
	}
	return out
}

// Clone 返回草稿的深拷贝，保证比较器内部快照不被外部改动污染。
func (d Draft) Clone() Draft {
	fields := make([]Field, len(d.Fields))
	for i, f := range d.Fields {
		fields[i] = f.Clone()
	}
	stones := make([]Tombstone, len(d.Tombstones))
	for i, t := range d.Tombstones {
		stones[i] = t.Clone()
	}
	return Draft{
		Version:    d.Version,
		UpdatedAt:  d.UpdatedAt,
		Fields:     fields,
		Tombstones: stones,
	}
}

// Checksum 计算草稿内容的稳定 SHA-256 摘要，作为可核对依据之一。
// 同一内容（含字段顺序）始终产生相同摘要。
func (d Draft) Checksum() string {
	h := sha256.New()
	write := func(s string) { h.Write([]byte(s)); h.Write([]byte{0}) }
	write(d.Version)
	write(d.UpdatedAt.UTC().Format(time.RFC3339Nano))
	for _, f := range d.Fields {
		write(f.ID)
		write(f.Name)
		write(f.Value)
		write(f.Source)
		write(f.SourceTime.UTC().Format(time.RFC3339Nano))
		write(string(f.Restore))
		write(string(f.Sync))
	}
	stoneIDs := make([]string, 0, len(d.Tombstones))
	for _, t := range d.Tombstones {
		stoneIDs = append(stoneIDs, t.FieldID)
	}
	sort.Strings(stoneIDs)
	for _, id := range stoneIDs {
		write(id)
	}
	return hex.EncodeToString(h.Sum(nil))
}
