package workflow

func SeedState() State {
	return State{
		Revision: 0,
		Steps: []Step{
			{
				ID:     "applicant",
				Title:  "申请人信息",
				Kind:   "form",
				Status: StepReady,
				Fields: []Field{
					{Key: "fullName", Label: "姓名", Placeholder: "请输入申请人姓名"},
					{Key: "email", Label: "电子邮箱", Placeholder: "name@example.com"},
					{Key: "phone", Label: "联系电话", Placeholder: "请输入联系电话"},
				},
				Inputs: map[string]string{},
			},
			{
				ID:     "project",
				Title:  "项目说明",
				Kind:   "form",
				Status: StepReady,
				Fields: []Field{
					{Key: "projectTitle", Label: "项目名称", Placeholder: "请输入项目名称"},
					{Key: "summary", Label: "项目摘要", Placeholder: "说明项目目标与范围", Multiline: true},
				},
				Inputs: map[string]string{},
			},
			{
				ID:     "documents",
				Title:  "附件材料",
				Kind:   "attachments",
				Status: StepReady,
				Inputs: map[string]string{},
			},
			{
				ID:     "review",
				Title:  "材料结论",
				Kind:   "conclusions",
				Status: StepReady,
				Fields: []Field{
					{Key: "reviewNotes", Label: "复核备注", Placeholder: "记录与附件无关的复核信息", Multiline: true},
				},
				Inputs: map[string]string{},
			},
			{
				ID:     "confirm",
				Title:  "最终确认",
				Kind:   "confirmation",
				Status: StepComplete,
				Fields: []Field{
					{Key: "signerName", Label: "确认人", Placeholder: "请输入确认人姓名"},
				},
				Inputs: map[string]string{"signerName": "林舟"},
			},
		},
		Attachments: []Attachment{
			{
				ID: "identity_card", StepID: "documents", Name: "身份证明.pdf",
				Kind: "pdf", Size: 48213, Version: 1, UpdatedAt: "2026-12-06T00:00:00Z",
			},
			{
				ID: "financial_report", StepID: "documents", Name: "财务报表.xlsx",
				Kind: "sheet", Size: 91304, Version: 1, UpdatedAt: "2026-12-06T00:00:00Z",
			},
			{
				ID: "proposal", StepID: "documents", Name: "项目方案.pdf",
				Kind: "pdf", Size: 257881, Version: 1, UpdatedAt: "2026-12-06T00:00:00Z",
			},
		},
		Conclusions: []Conclusion{
			{
				ID: "identity_check", StepID: "review", Label: "身份材料已核验",
				Text:          "姓名与身份证明一致，证件在有效期内。",
				AttachmentIDs: []string{"identity_card"}, Valid: true,
			},
			{
				ID: "financial_check", StepID: "review", Label: "财务材料可读",
				Text:          "报表完整，关键金额与本项目预算一致。",
				AttachmentIDs: []string{"financial_report"}, Valid: true,
			},
			{
				ID: "proposal_check", StepID: "review", Label: "项目方案完整",
				Text:          "方案包含目标、范围、里程碑与验收标准。",
				AttachmentIDs: []string{"proposal"}, Valid: true,
			},
		},
		Confirmation: Confirmation{
			ID: "final_confirmation", StepID: "confirm", Label: "全部材料结论已复核",
			ConclusionIDs: []string{"identity_check", "financial_check", "proposal_check"},
			Signature:     "林舟",
			Valid:         true,
		},
		Trash:       []TrashEntry{},
		LastChanged: "2026-12-06T00:00:00Z",
	}
}

func (s State) stepByID(id string) *Step {
	for i := range s.Steps {
		if s.Steps[i].ID == id {
			return &s.Steps[i]
		}
	}
	return nil
}

func (s State) attachmentByID(id string) *Attachment {
	for i := range s.Attachments {
		if s.Attachments[i].ID == id {
			return &s.Attachments[i]
		}
	}
	return nil
}

func (s State) conclusionByID(id string) *Conclusion {
	for i := range s.Conclusions {
		if s.Conclusions[i].ID == id {
			return &s.Conclusions[i]
		}
	}
	return nil
}

func (s State) activeAttachment(id string) bool {
	return s.attachmentByID(id) != nil
}

func (s State) referencesFor(attachmentID string) []Reference {
	stepRefs := map[string]bool{}
	conclusionRefs := []Reference{}
	confirmationRefs := []Reference{}
	affectedConclusionIDs := map[string]bool{}

	for _, conclusion := range s.Conclusions {
		if containsString(conclusion.AttachmentIDs, attachmentID) {
			conclusionRefs = append(conclusionRefs, Reference{
				Kind: "conclusion", ID: conclusion.ID, StepID: conclusion.StepID, Label: conclusion.Label,
			})
			affectedConclusionIDs[conclusion.ID] = true
			stepRefs[conclusion.StepID] = true
		}
	}

	for _, conclusionID := range s.Confirmation.ConclusionIDs {
		if affectedConclusionIDs[conclusionID] {
			confirmationRefs = append(confirmationRefs, Reference{
				Kind: "confirmation", ID: s.Confirmation.ID, StepID: s.Confirmation.StepID,
				Label: s.Confirmation.Label,
			})
			stepRefs[s.Confirmation.StepID] = true
			break
		}
	}

	refs := make([]Reference, 0, len(stepRefs)+len(conclusionRefs)+len(confirmationRefs))
	for _, step := range s.Steps {
		if stepRefs[step.ID] {
			refs = append(refs, Reference{Kind: "step", ID: step.ID, StepID: step.ID, Label: step.Title})
		}
	}
	refs = append(refs, conclusionRefs...)
	refs = append(refs, confirmationRefs...)
	return refs
}

func affectedItems(s State, attachmentID string) (stepIDs, conclusionIDs, confirmationIDs []string, refs []Reference) {
	stepIDs = []string{}
	conclusionIDs = []string{}
	confirmationIDs = []string{}
	refs = s.referencesFor(attachmentID)
	for _, ref := range refs {
		switch ref.Kind {
		case "step":
			stepIDs = append(stepIDs, ref.ID)
		case "conclusion":
			conclusionIDs = append(conclusionIDs, ref.ID)
		case "confirmation":
			confirmationIDs = append(confirmationIDs, ref.ID)
		}
	}
	return
}

func invalidateReferences(s *State, attachmentID, action string, revision int64) Invalidation {
	_, conclusionIDs, confirmationIDs, _ := affectedItems(*s, attachmentID)
	for _, conclusionID := range conclusionIDs {
		conclusion := s.conclusionByID(conclusionID)
		if conclusion == nil {
			continue
		}
		conclusion.Valid = false
		conclusion.InvalidatedBy = action + ":" + attachmentID
		conclusion.InvalidatedAt = revision
	}
	if len(confirmationIDs) > 0 {
		s.Confirmation.Valid = false
		s.Confirmation.InvalidatedBy = action + ":" + attachmentID
		s.Confirmation.InvalidatedAt = revision
	}

	stepIDs := groupStepIDs(*s, conclusionIDs, confirmationIDs)
	for _, stepID := range stepIDs {
		step := s.stepByID(stepID)
		if step == nil {
			continue
		}
		step.Status = StepReopened
		step.ReopenedAt = revision
	}
	return Invalidation{
		ConclusionIDs:   conclusionIDs,
		ConfirmationIDs: confirmationIDs,
		StepIDs:         stepIDs,
	}
}

func groupStepIDs(s State, conclusionIDs, confirmationIDs []string) []string {
	seen := map[string]bool{}
	ids := []string{}
	for _, id := range conclusionIDs {
		if conclusion := s.conclusionByID(id); conclusion != nil && !seen[conclusion.StepID] {
			seen[conclusion.StepID] = true
			ids = append(ids, conclusion.StepID)
		}
	}
	for _, id := range confirmationIDs {
		if s.Confirmation.ID == id && !seen[s.Confirmation.StepID] {
			seen[s.Confirmation.StepID] = true
			ids = append(ids, s.Confirmation.StepID)
		}
	}
	return ids
}

func containsString(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}
