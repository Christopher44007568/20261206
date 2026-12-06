package workflow

import "testing"

func TestDeletedAttachmentIsRecoverableWithoutOverwritingLaterText(t *testing.T) {
	store := NewStore()
	assertApplied(t, store.Execute(Command{
		Command: "update_input", StepID: "review", Key: "reviewNotes", Value: "删除前的复核备注",
	}))
	before := store.Snapshot()

	preview := preview(t, store, "delete", "proposal")
	deleted := applyPreview(t, store, "delete", "delete-proposal", "", preview)
	assertApplied(t, deleted)
	state := *deleted.State
	if findAttachment(state, "proposal") != nil {
		t.Fatalf("deleted attachment must leave the active list")
	}
	if len(state.Trash) != 1 || state.Trash[0].Attachment.ID != "proposal" {
		t.Fatalf("deleted attachment must be recoverable: %#v", state.Trash)
	}
	if findConclusion(t, state, "proposal_check").Valid {
		t.Fatalf("deleted attachment must invalidate its referenced conclusion")
	}
	if !findConclusion(t, state, "identity_check").Valid {
		t.Fatalf("unreferenced conclusion changed")
	}

	assertApplied(t, store.Execute(Command{
		Command: "update_conclusion", ConclusionID: "proposal_check",
		Value: "用户删除附件后重新整理的项目结论",
	}))
	assertApplied(t, store.Execute(Command{
		Command: "update_input", StepID: "applicant", Key: "fullName", Value: "后改的申请人姓名",
	}))
	later := store.Snapshot()

	restore := store.Execute(Command{
		Command: "restore_attachment", TrashID: deleted.State.Trash[0].TrashID,
		ExpectedRevision: later.Revision,
	})
	assertApplied(t, restore)
	restored := *restore.State
	if findAttachment(restored, "proposal") == nil {
		t.Fatalf("restored attachment should return to the active list")
	}
	if len(restored.Trash) != 0 {
		t.Fatalf("restored trash entry should be removed")
	}
	conclusion := findConclusion(t, restored, "proposal_check")
	if conclusion.Text != "用户删除附件后重新整理的项目结论" {
		t.Fatalf("restore overwrote later conclusion text: %q", conclusion.Text)
	}
	if conclusion.Valid {
		t.Fatalf("restore must not silently re-validate the conclusion")
	}
	if got := findStep(t, restored, "review").Inputs["reviewNotes"]; got != "删除前的复核备注" {
		t.Fatalf("restore changed review notes: %q", got)
	}
	if got := findStep(t, restored, "applicant").Inputs["fullName"]; got != "后改的申请人姓名" {
		t.Fatalf("restore changed an unreferenced input: %q", got)
	}
	if beforeStepStatus(before, "documents") != findStep(t, restored, "documents").Status {
		t.Fatalf("document step status was disturbed by restore")
	}

	assertApplied(t, store.Execute(Command{
		Command: "resolve_conclusion", ConclusionID: "proposal_check",
	}))
	confirmed := store.Execute(Command{
		Command: "confirm_all", Signature: "林舟",
	})
	assertApplied(t, confirmed)
	final := *confirmed.State
	if !final.Confirmation.Valid || final.Confirmation.Signature != "林舟" {
		t.Fatalf("final confirmation did not recover: %#v", final.Confirmation)
	}
}

func TestPreviewRequiredAndStaleRevision(t *testing.T) {
	store := NewStore()
	direct := applyPreview(t, store, "delete", "direct-delete", "", Preview{
		AttachmentID: "proposal", Revision: store.Snapshot().Revision,
	})
	if direct.Status != StatusPreviewRequired || direct.OK {
		t.Fatalf("direct mutation must require preview: %#v", direct)
	}
	state := store.Snapshot()
	if findAttachment(state, "proposal") == nil || len(state.Trash) != 0 {
		t.Fatalf("failed direct mutation changed state: %#v", state)
	}

	stalePreview := preview(t, store, "replace", "proposal")
	assertApplied(t, store.Execute(Command{
		Command: "update_input", StepID: "project", Key: "summary", Value: "无关字段修改",
	}))
	stale := applyPreview(t, store, "replace", "stale-replace", "新方案.pdf", stalePreview)
	if stale.Status != StatusStaleRevision || stale.OK {
		t.Fatalf("stale preview should be rejected: %#v", stale)
	}
	state = store.Snapshot()
	if attachment := findAttachment(state, "proposal"); attachment == nil || attachment.Version != 1 {
		t.Fatalf("stale mutation altered attachment: %#v", attachment)
	}
	if !findConclusion(t, state, "proposal_check").Valid {
		t.Fatalf("stale mutation invalidated state")
	}
}

func TestRepeatedRequestDoesNotApplyTwice(t *testing.T) {
	store := NewStore()
	preview := preview(t, store, "replace", "proposal")
	command := Command{
		RequestID: "same-replace", Command: "replace_attachment", Action: "replace",
		AttachmentID: "proposal", Name: "项目方案-v2.pdf",
		ConfirmationToken: preview.Token, ExpectedRevision: preview.Revision,
	}
	first := store.Execute(command)
	assertApplied(t, first)
	if findAttachment(*first.State, "proposal").Version != 2 {
		t.Fatalf("first replacement version incorrect")
	}
	second := store.Execute(command)
	if second.Status != StatusReplayed || !second.OK {
		t.Fatalf("duplicate request should replay: %#v", second)
	}
	if findAttachment(*second.State, "proposal").Version != 2 {
		t.Fatalf("duplicate request must not increment version twice")
	}
}

func TestSnapshotIsDeeplyDetached(t *testing.T) {
	store := NewStore()
	state := store.Snapshot()
	state.Steps[0].Inputs["fullName"] = "不应回写"
	state.Conclusions[0].Text = "不应回写"
	state.Trash = append(state.Trash, TrashEntry{TrashID: "fake"})
	fresh := store.Snapshot()
	if fresh.Steps[0].Inputs["fullName"] != "" {
		t.Fatalf("snapshot mutation leaked into store inputs")
	}
	if fresh.Conclusions[0].Text == "不应回写" {
		t.Fatalf("snapshot mutation leaked into store conclusions")
	}
	if len(fresh.Trash) != 0 {
		t.Fatalf("snapshot mutation leaked into store trash")
	}
}
