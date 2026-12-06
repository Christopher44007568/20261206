package workflow

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"sync"
	"time"
)

const (
	StatusOK              = "ok"
	StatusApplied         = "applied"
	StatusPreviewReady    = "preview_ready"
	StatusReplayed        = "replayed"
	StatusInvalid         = "invalid"
	StatusNotFound        = "not_found"
	StatusStaleRevision   = "stale_revision"
	StatusPreviewRequired = "preview_required"
	StatusPreviewMismatch = "preview_mismatch"
	StatusPreviewExpired  = "preview_expired"
	StatusConflict        = "conflict"
	StatusBlocked         = "blocked"
	StatusFailed          = "failed"
)

type Command struct {
	RequestID         string `json:"requestId"`
	SessionID         string `json:"sessionId,omitempty"`
	Command           string `json:"command"`
	Action            string `json:"action,omitempty"`
	StepID            string `json:"stepId,omitempty"`
	Key               string `json:"key,omitempty"`
	Value             string `json:"value,omitempty"`
	ConclusionID      string `json:"conclusionId,omitempty"`
	AttachmentID      string `json:"attachmentId,omitempty"`
	TrashID           string `json:"trashId,omitempty"`
	Name              string `json:"name,omitempty"`
	Size              int64  `json:"size,omitempty"`
	Signature         string `json:"signature,omitempty"`
	ConfirmationToken string `json:"confirmationToken,omitempty"`
	ExpectedRevision  int64  `json:"expectedRevision,omitempty"`
}

type cachedResult struct {
	command string
	result  Result
}

type pendingPreview struct {
	action       string
	attachmentID string
	revision     int64
	expiresAt    time.Time
}

type Store struct {
	mu           sync.RWMutex
	state        State
	pending      map[string]pendingPreview
	requestCache map[string]cachedResult
	now          func() time.Time
}

func NewStore() *Store {
	return &Store{
		state:        SeedState(),
		pending:      map[string]pendingPreview{},
		requestCache: map[string]cachedResult{},
		now:          time.Now,
	}
}

func (s *Store) Snapshot() State {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneState(s.state)
}

func (s *Store) Execute(command Command) Result {
	s.mu.Lock()
	defer s.mu.Unlock()

	if cached, ok := s.replay(command); ok {
		return cached.result
	}

	var result Result
	switch command.Command {
	case "preview_attachment_change":
		result = s.previewAttachment(command)
	case "replace_attachment", "delete_attachment":
		result = s.applyAttachmentChange(command)
	case "restore_attachment":
		result = s.restoreAttachment(command)
	case "update_input":
		result = s.updateInput(command)
	case "update_conclusion":
		result = s.updateConclusion(command)
	case "resolve_conclusion":
		result = s.resolveConclusion(command)
	case "confirm_all":
		result = s.confirmAll(command)
	default:
		result = failure(StatusInvalid, "未知操作", s.state.Revision)
	}
	s.remember(command, result)
	return result
}

func (s *Store) PreviewFor(attachmentID, action string, revision int64) Result {
	s.mu.Lock()
	defer s.mu.Unlock()
	command := Command{
		Command: "preview_attachment_change", Action: action,
		AttachmentID: attachmentID, ExpectedRevision: revision,
	}
	return s.previewAttachment(command)
}

func (s *Store) replay(command Command) (cachedResult, bool) {
	if command.RequestID == "" {
		return cachedResult{}, false
	}
	entry, ok := s.requestCache[command.RequestID]
	if !ok {
		return cachedResult{}, false
	}
	if entry.command != command.Command {
		conflict := failure(StatusConflict, "请求编号已用于其他操作", s.state.Revision)
		return cachedResult{result: conflict}, true
	}
	entry.result.Status = StatusReplayed
	entry.result.Message = "该操作已执行，返回原结果"
	entry.result.State = statePointer(s.state)
	return entry, true
}

func (s *Store) remember(command Command, result Result) {
	if command.RequestID == "" {
		return
	}
	s.requestCache[command.RequestID] = cachedResult{command: command.Command, result: result}
}

func (s *Store) updateInput(command Command) Result {
	step := s.state.stepByID(command.StepID)
	if step == nil {
		return failure(StatusNotFound, "步骤不存在", s.state.Revision)
	}
	if !knownField(step, command.Key) {
		return failure(StatusInvalid, "字段不属于该步骤", s.state.Revision)
	}
	next := cloneState(s.state)
	step = next.stepByID(command.StepID)
	step.Inputs[command.Key] = command.Value
	next.Revision = s.state.Revision + 1
	next.LastChanged = nowUTC()
	return s.commit(next, StatusApplied, "步骤内容已保存", nil)
}

func (s *Store) updateConclusion(command Command) Result {
	conclusion := s.state.conclusionByID(command.ConclusionID)
	if conclusion == nil {
		return failure(StatusNotFound, "结论不存在", s.state.Revision)
	}
	if strings.TrimSpace(command.Value) == "" {
		return failure(StatusInvalid, "结论内容不能为空", s.state.Revision)
	}
	next := cloneState(s.state)
	next.conclusionByID(command.ConclusionID).Text = command.Value
	next.Revision = s.state.Revision + 1
	next.LastChanged = nowUTC()
	return s.commit(next, StatusApplied, "结论文字已保存，状态保持不变", nil)
}

func (s *Store) resolveConclusion(command Command) Result {
	conclusion := s.state.conclusionByID(command.ConclusionID)
	if conclusion == nil {
		return failure(StatusNotFound, "结论不存在", s.state.Revision)
	}
	if !s.attachmentsAvailable(conclusion.AttachmentIDs) {
		return failure(StatusBlocked, "结论引用的附件已不可用，请先恢复附件", s.state.Revision)
	}
	next := cloneState(s.state)
	conclusion = next.conclusionByID(command.ConclusionID)
	conclusion.Valid = true
	conclusion.InvalidatedBy = ""
	conclusion.InvalidatedAt = 0
	if review := next.stepByID(conclusion.StepID); review != nil && allConclusionsValid(next) {
		review.Status = StepReady
	}
	next.Revision = s.state.Revision + 1
	next.LastChanged = nowUTC()
	return s.commit(next, StatusApplied, "结论已重新确认", nil)
}

func (s *Store) confirmAll(command Command) Result {
	if strings.TrimSpace(command.Signature) == "" {
		return failure(StatusInvalid, "请填写确认人", s.state.Revision)
	}
	if !allConclusionsValid(s.state) {
		return failure(StatusBlocked, "仍有结论待重新确认", s.state.Revision)
	}
	next := cloneState(s.state)
	next.Confirmation.Valid = true
	next.Confirmation.Signature = command.Signature
	next.Confirmation.InvalidatedBy = ""
	next.Confirmation.InvalidatedAt = 0
	if step := next.stepByID(next.Confirmation.StepID); step != nil {
		step.Status = StepComplete
	}
	next.Revision = s.state.Revision + 1
	next.LastChanged = nowUTC()
	return s.commit(next, StatusApplied, "最终确认已更新", nil)
}

func (s *Store) previewAttachment(command Command) Result {
	if !validAttachmentAction(command.Action) {
		return failure(StatusInvalid, "附件操作必须是 replace 或 delete", s.state.Revision)
	}
	attachment := s.state.attachmentByID(command.AttachmentID)
	if attachment == nil {
		return failure(StatusNotFound, "附件不存在或已删除", s.state.Revision)
	}
	if command.ExpectedRevision != 0 && command.ExpectedRevision != s.state.Revision {
		return failure(StatusStaleRevision, "表单已更新，请重新获取影响范围", s.state.Revision)
	}

	expires := s.now().UTC().Add(5 * time.Minute)
	token := newToken()
	s.pending[token] = pendingPreview{
		action: command.Action, attachmentID: command.AttachmentID,
		revision: s.state.Revision, expiresAt: expires,
	}
	s.expirePreviews()

	stepIDs, conclusionIDs, confirmationIDs, refs := affectedItems(s.state, command.AttachmentID)
	result := Result{
		OK:       true,
		Status:   StatusPreviewReady,
		Message:  "已找出附件引用，等待用户确认",
		Revision: s.state.Revision,
		Preview: &Preview{
			Token: token, Action: command.Action, AttachmentID: attachment.ID,
			AttachmentName: attachment.Name, Revision: s.state.Revision,
			References: refs, AffectedStepIDs: stepIDs,
			AffectedConclusionIDs: conclusionIDs, AffectedConfirmationIDs: confirmationIDs,
			ExpiresAt: expires.Format(time.RFC3339),
		},
	}
	return result
}

func (s *Store) applyAttachmentChange(command Command) Result {
	action := ""
	if command.Command == "replace_attachment" {
		action = "replace"
	} else if command.Command == "delete_attachment" {
		action = "delete"
	}
	if command.Action != "" && command.Action != action {
		return failure(StatusInvalid, "操作类型与命令不一致", s.state.Revision)
	}
	if command.ExpectedRevision != s.state.Revision {
		delete(s.pending, command.ConfirmationToken)
		return failure(StatusStaleRevision, "表单已更新，本次确认已失效", s.state.Revision)
	}
	pending, ok := s.pending[command.ConfirmationToken]
	if !ok {
		return failure(StatusPreviewRequired, "请先预览附件影响范围并确认", s.state.Revision)
	}
	if !s.now().Before(pending.expiresAt) {
		delete(s.pending, command.ConfirmationToken)
		return failure(StatusPreviewExpired, "确认已过期，请重新预览", s.state.Revision)
	}
	if pending.action != action || pending.attachmentID != command.AttachmentID {
		return failure(StatusPreviewMismatch, "确认内容与当前附件操作不匹配", s.state.Revision)
	}

	attachment := s.state.attachmentByID(command.AttachmentID)
	if attachment == nil {
		delete(s.pending, command.ConfirmationToken)
		return failure(StatusNotFound, "附件不存在或已删除", s.state.Revision)
	}

	next := cloneState(s.state)
	newRevision := s.state.Revision + 1
	invalidation := invalidateReferences(&next, command.AttachmentID, action, newRevision)
	message := ""

	if action == "replace" {
		replacement := next.attachmentByID(command.AttachmentID)
		if strings.TrimSpace(command.Name) != "" {
			replacement.Name = strings.TrimSpace(command.Name)
		}
		if command.Size > 0 {
			replacement.Size = command.Size
		}
		replacement.Version++
		replacement.UpdatedAt = nowUTC()
		message = "附件已替换，仅重开了引用它的结论与确认"
	} else {
		trash := TrashEntry{
			TrashID:           trashID(command.AttachmentID, newRevision),
			Attachment:        *attachment,
			ReferencedBy:      s.state.referencesFor(command.AttachmentID),
			DeletedAt:         nowUTC(),
			DeletedAtRevision: newRevision,
		}
		next.Trash = append(next.Trash, trash)
		next.Attachments = removeAttachment(next.Attachments, command.AttachmentID)
		message = "附件已移入可恢复区，仅重开了引用它的结论与确认"
	}

	next.Revision = newRevision
	next.LastChanged = nowUTC()
	delete(s.pending, command.ConfirmationToken)
	return s.commit(next, StatusApplied, message, &invalidation)
}

func (s *Store) restoreAttachment(command Command) Result {
	if command.ExpectedRevision != 0 && command.ExpectedRevision != s.state.Revision {
		return failure(StatusStaleRevision, "表单已更新，请重新操作", s.state.Revision)
	}
	entry, ok := findTrash(s.state.Trash, command.TrashID)
	if !ok {
		return failure(StatusNotFound, "回收区中不存在该附件", s.state.Revision)
	}
	if s.state.activeAttachment(entry.Attachment.ID) {
		return failure(StatusConflict, "当前已有同名附件，不能直接恢复旧版本", s.state.Revision)
	}

	next := cloneState(s.state)
	restored := entry.Attachment
	restored.UpdatedAt = nowUTC()
	next.Attachments = append(next.Attachments, restored)
	next.Trash = removeTrash(next.Trash, command.TrashID)
	next.Revision = s.state.Revision + 1
	next.LastChanged = nowUTC()
	return s.commit(next, StatusApplied, "旧附件已恢复；现有文字内容保持不变", nil)
}

func validAttachmentAction(action string) bool {
	return action == "replace" || action == "delete"
}

func (s *Store) expirePreviews() {
	now := s.now()
	for token, preview := range s.pending {
		if !now.Before(preview.expiresAt) {
			delete(s.pending, token)
		}
	}
}

func trashID(attachmentID string, revision int64) string {
	return fmt.Sprintf("trash_%s_%d_%s", attachmentID, revision, newToken()[:6])
}

func removeAttachment(items []Attachment, id string) []Attachment {
	next := make([]Attachment, 0, len(items))
	for _, item := range items {
		if item.ID != id {
			next = append(next, item)
		}
	}
	return next
}

func removeTrash(items []TrashEntry, id string) []TrashEntry {
	next := make([]TrashEntry, 0, len(items))
	for _, item := range items {
		if item.TrashID != id {
			next = append(next, item)
		}
	}
	return next
}

func findTrash(items []TrashEntry, id string) (TrashEntry, bool) {
	for _, item := range items {
		if item.TrashID == id {
			return item, true
		}
	}
	return TrashEntry{}, false
}

func (s *Store) commit(next State, status, message string, invalidation *Invalidation) Result {
	s.state = next
	state := cloneState(next)
	return Result{
		OK: true, Status: status, Message: message,
		Revision: next.Revision, State: &state, Invalidated: invalidation,
	}
}

func statePointer(state State) *State {
	copy := cloneState(state)
	return &copy
}

func failure(status, message string, revision int64) Result {
	return Result{OK: false, Status: status, Message: message, Revision: revision}
}

func knownField(step *Step, key string) bool {
	for _, field := range step.Fields {
		if field.Key == key {
			return true
		}
	}
	return false
}

func allConclusionsValid(state State) bool {
	for _, conclusion := range state.Conclusions {
		if !conclusion.Valid {
			return false
		}
	}
	return true
}

func (s *Store) attachmentsAvailable(ids []string) bool {
	for _, id := range ids {
		if !s.state.activeAttachment(id) {
			return false
		}
	}
	return true
}

func newToken() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}
