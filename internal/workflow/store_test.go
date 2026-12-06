package workflow

import (
	"fmt"
	"testing"
)

func preview(t *testing.T, store *Store, action, attachmentID string) Preview {
	t.Helper()
	result := store.Execute(Command{
		RequestID: fmt.Sprintf("preview-%s-%s", action, attachmentID),
		Command:   "preview_attachment_change",
		Action:    action, AttachmentID: attachmentID,
		ExpectedRevision: store.Snapshot().Revision,
	})
	if !result.OK || result.Status != StatusPreviewReady || result.Preview == nil {
		t.Fatalf("preview failed: %#v", result)
	}
	return *result.Preview
}

func applyPreview(t *testing.T, store *Store, action, requestID, name string, preview Preview) Result {
	t.Helper()
	command := "delete_attachment"
	if action == "replace" {
		command = "replace_attachment"
	}
	return store.Execute(Command{
		RequestID: requestID, Command: command, Action: action,
		AttachmentID: preview.AttachmentID, Name: name,
		ConfirmationToken: preview.Token, ExpectedRevision: preview.Revision,
	})
}

func findStep(t *testing.T, state State, id string) Step {
	t.Helper()
	for _, step := range state.Steps {
		if step.ID == id {
			return step
		}
	}
	t.Fatalf("step %s not found", id)
	return Step{}
}

func findConclusion(t *testing.T, state State, id string) Conclusion {
	t.Helper()
	for _, conclusion := range state.Conclusions {
		if conclusion.ID == id {
			return conclusion
		}
	}
	t.Fatalf("conclusion %s not found", id)
	return Conclusion{}
}

func findAttachment(state State, id string) *Attachment {
	for i := range state.Attachments {
		if state.Attachments[i].ID == id {
			return &state.Attachments[i]
		}
	}
	return nil
}

func TestReplacementInvalidatesOnlyReferencedItems(t *testing.T) {
	store := NewStore()
	assertApplied(t, store.Execute(Command{
		Command: "update_input", StepID: "applicant", Key: "fullName", Value: "林舟",
	}))
	assertApplied(t, store.Execute(Command{
		Command: "update_input", StepID: "project", Key: "projectTitle", Value: "海岸监测计划",
	}))
	assertApplied(t, store.Execute(Command{
		Command: "update_input", StepID: "review", Key: "reviewNotes", Value: "预算口径已人工复核",
	}))
	before := store.Snapshot()

	preview := preview(t, store, "replace", "proposal")
	if len(preview.AffectedConclusionIDs) != 1 || preview.AffectedConclusionIDs[0] != "proposal_check" {
		t.Fatalf("unexpected affected conclusions: %#v", preview.AffectedConclusionIDs)
	}
	if len(preview.AffectedStepIDs) != 2 {
		t.Fatalf("expected review and confirm only, got %#v", preview.AffectedStepIDs)
	}
	if len(preview.AffectedConfirmationIDs) != 1 {
		t.Fatalf("expected final confirmation invalidation, got %#v", preview.AffectedConfirmationIDs)
	}

	result := applyPreview(t, store, "replace", "replace-proposal", "项目方案-v2.pdf", preview)
	if result.Status != StatusApplied || !result.OK {
		t.Fatalf("replace failed: %#v", result)
	}
	after := *result.State

	identity := findConclusion(t, after, "identity_check")
	financial := findConclusion(t, after, "financial_check")
	proposal := findConclusion(t, after, "proposal_check")
	if !identity.Valid || !financial.Valid {
		t.Fatalf("unreferenced conclusions must stay valid: %#v %#v", identity, financial)
	}
	if proposal.Valid || proposal.InvalidatedBy != "replace:proposal" {
		t.Fatalf("referenced conclusion should be invalidated: %#v", proposal)
	}
	if after.Confirmation.Valid {
		t.Fatalf("confirmation should be invalidated")
	}
	if findStep(t, after, "review").Status != StepReopened || findStep(t, after, "confirm").Status != StepReopened {
		t.Fatalf("review and confirmation steps should reopen")
	}
	if findStep(t, after, "documents").Status != beforeStepStatus(before, "documents") {
		t.Fatalf("attachment step status should not reopen")
	}
	if got := findStep(t, after, "applicant").Inputs["fullName"]; got != "林舟" {
		t.Fatalf("unreferenced input changed: %q", got)
	}
	if got := findStep(t, after, "project").Inputs["projectTitle"]; got != "海岸监测计划" {
		t.Fatalf("unreferenced step input changed: %q", got)
	}
	if got := findStep(t, after, "review").Inputs["reviewNotes"]; got != "预算口径已人工复核" {
		t.Fatalf("review notes should be preserved: %q", got)
	}
	replaced := findAttachment(after, "proposal")
	if replaced == nil || replaced.Version != 2 || replaced.Name != "项目方案-v2.pdf" {
		t.Fatalf("replacement metadata incorrect: %#v", replaced)
	}
}

func beforeStepStatus(state State, id string) string {
	for _, step := range state.Steps {
		if step.ID == id {
			return step.Status
		}
	}
	return ""
}

func assertApplied(t *testing.T, result Result) {
	t.Helper()
	if !result.OK || result.Status != StatusApplied {
		t.Fatalf("expected applied result, got %#v", result)
	}
}
