package formdraft

import "time"

// RestoreState 描述字段相对于“外部已删除”事实的恢复状态。
type RestoreState string

const (
	// RestoreNone 表示该字段与外部删除无关。
	RestoreNone RestoreState = "none"
	// RestorePending 表示字段已进入待恢复区，等待用户显式决定。
	RestorePending RestoreState = "pending"
	// RestoreRestored 表示用户已显式恢复该字段。
	RestoreRestored RestoreState = "restored"
	// RestoreConfirmedDeleted 表示用户确认接受删除。
	RestoreConfirmedDeleted RestoreState = "confirmed_deleted"
)

// SyncState 是字段级同步状态。零值不是“已同步”，避免默认值误判。
type SyncState string

const (
	SyncUnknown       SyncState = ""
	SyncSynced        SyncState = "synced"
	SyncPendingReview SyncState = "pending_review"
	SyncConflict      SyncState = "conflict"
	SyncLocalOnly     SyncState = "local_only"
)

// Synced 仅在字段显式标记为 synced 时为真，待审字段不算已同步。
func (s SyncState) Synced() bool { return s == SyncSynced }

// Field 是表单草稿中的一个字段。字段以稳定 ID 对齐，名称仅用于展示，
// 同名但 ID 不同的两个字段永远不会被合并。
type Field struct {
	ID         string       `json:"id"`
	Name       string       `json:"name"`
	Value      string       `json:"value"`
	Source     string       `json:"source"`
	SourceTime time.Time    `json:"sourceTime"`
	Restore    RestoreState `json:"restore,omitempty"`
	Sync       SyncState    `json:"sync,omitempty"`
}

// Clone 返回字段的深拷贝，避免调用方通过别名修改草稿内部数据。
func (f Field) Clone() Field {
	return Field{
		ID:         f.ID,
		Name:       f.Name,
		Value:      f.Value,
		Source:     f.Source,
		SourceTime: f.SourceTime,
		Restore:    f.Restore,
		Sync:       f.Sync,
	}
}

// Tombstone 记录一次外部删除，用于防止字段被静默重新创建。
type Tombstone struct {
	FieldID    string    `json:"fieldId"`
	FieldName  string    `json:"fieldName"`
	DeletedAt  time.Time `json:"deletedAt"`
	Source     string    `json:"source"`
	SourceTime time.Time `json:"sourceTime"`
}

// Clone 深拷贝墓碑。
func (t Tombstone) Clone() Tombstone {
	return Tombstone{
		FieldID:    t.FieldID,
		FieldName:  t.FieldName,
		DeletedAt:  t.DeletedAt,
		Source:     t.Source,
		SourceTime: t.SourceTime,
	}
}
