package formdraft

import "sync"

// ViewState 是比较开始时表单界面的位置信息，取消比较时需原样恢复。
type ViewState struct {
	FocusedFieldID string `json:"focusedFieldId"`
	ScrollX        int    `json:"scrollX"`
	ScrollY        int    `json:"scrollY"`
}

// snapshot 保存进入比较时的完整现场。
type snapshot struct {
	draft Draft
	view  ViewState
}

// Session 表示一次跨会话比较。它是并发安全的。
// 过滤只隐藏可见项，绝不改动报告事实或工作草稿。
type Session struct {
	mu sync.Mutex

	differ   FormDraftDiffer
	original snapshot

	working Draft
	view    ViewState

	report   Report
	recovery []RecoveryItem

	// hidden 仅记录被过滤器隐藏的字段 ID；清空过滤即可全部恢复可见。
	hidden map[string]bool

	active bool
}

// StartSession 基于当前草稿与对端草稿开启只读比较，并保存现场快照。
func StartSession(differ FormDraftDiffer, current, other Draft, view ViewState) *Session {
	currentSnap := current.Clone()
	s := &Session{
		differ:   differ,
		original: snapshot{draft: currentSnap, view: view},
		working:  currentSnap,
		view:     view,
		hidden:   map[string]bool{},
		active:   true,
	}
	s.report = differ.Compare(currentSnap, other.Clone())

	// 外部删除字段在会话开始时即进入待恢复区。
	for _, row := range s.report.Rows {
		if row.Change == ChangeRemoved && row.DeletedExternally && row.Current != nil {
			field := row.Current.Clone()
			field.Restore = RestorePending
			s.recovery = append(s.recovery, RecoveryItem{
				FieldID:   field.ID,
				FieldName: field.Name,
				Field:     field,
				State:     RestorePending,
				Reason:    "deleted_in_other_draft_awaiting_user_restore",
			})
		}
	}
	return s
}

// Report 返回差异报告（过滤不影响报告内容）。
func (s *Session) Report() Report {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.report
}

// Filter 按变更类型隐藏可见项。被过滤的行只是不可见，事实不变。
// 传入的 types 为要隐藏的变更类型。
func (s *Session) Filter(hide ...ChangeType) {
	s.mu.Lock()
	defer s.mu.Unlock()
	hideSet := map[ChangeType]bool{}
	for _, t := range hide {
		hideSet[t] = true
	}
	s.hidden = map[string]bool{}
	for _, row := range s.report.Rows {
		if hideSet[row.Change] {
			s.hidden[row.FieldID] = true
		}
	}
}

// ClearFilter 清空过滤，所有行重新可见。
func (s *Session) ClearFilter() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hidden = map[string]bool{}
}

// VisibleRows 返回当前可见的差异行。隐藏项不参与展示，但仍在报告中。
func (s *Session) VisibleRows() []FieldDiff {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]FieldDiff, 0, len(s.report.Rows))
	for _, row := range s.report.Rows {
		if !s.hidden[row.FieldID] {
			out = append(out, row)
		}
	}
	return out
}

// IsHidden 报告字段是否被过滤隐藏。
func (s *Session) IsHidden(fieldID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hidden[fieldID]
}

// Recovery 返回待恢复区的拷贝。
func (s *Session) Recovery() []RecoveryItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]RecoveryItem, len(s.recovery))
	copy(out, s.recovery)
	return out
}
