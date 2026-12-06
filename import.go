package main

import (
	"context"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"
)

type writePlan struct {
	file  ScannedFile
	reps  []Replacement
	edits []Edit
	next  string
	tmp   string
}

func (a *App) Import(req ImportRequest) (*ImportResponse, bool, error) {
	return a.ImportContext(context.Background(), req)
}

func (a *App) ImportContext(ctx context.Context, req ImportRequest) (*ImportResponse, bool, error) {
	req.Entry = normalizeEntry(req.Entry)
	if strings.TrimSpace(req.Root) == "" {
		req.Root = DefaultRoot()
	}
	opID := ensureOperationID("IMPORT", req.OperationID)
	key := "import:" + opID
	base := MigrationRecord{
		Kind:        "import",
		OperationID: opID,
		Entry:       req.Entry,
		Root:        req.Root,
	}
	raw, reused, err := a.Ledger.Do(key, base, func() (any, error) {
		a.mu.Lock()
		defer a.mu.Unlock()

		if req.DelayMS > 0 {
			timer := time.NewTimer(time.Duration(req.DelayMS) * time.Millisecond)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-timer.C:
			}
		}
		report, scanErr := ScanDirectory(req.Root)
		if scanErr != nil {
			return nil, scanErr
		}
		selected, findErr := FindReplacements(report, req.ReplacementIDs)
		if findErr != nil {
			return nil, findErr
		}
		if fault := injectedFault(req.FaultPath, "analyze", report, selected); fault != nil {
			return nil, fault
		}

		plansByPath := map[string]*writePlan{}
		for _, r := range selected {
			var source *ScannedFile
			for i := range report.Files {
				if report.Files[i].Path == r.File {
					source = &report.Files[i]
					break
				}
			}
			if source == nil {
				return nil, &Fault{Code: "file_missing_in_scan", Message: "扫描结果中找不到文件：" + r.File}
			}
			plan := plansByPath[r.File]
			if plan == nil {
				plan = &writePlan{file: *source}
				plansByPath[r.File] = plan
			}
			plan.reps = append(plan.reps, r)
			plan.edits = append(plan.edits, replacementEdit(r))
		}

		plans := make([]*writePlan, 0, len(plansByPath))
		for _, plan := range plansByPath {
			next, editErr := applyEdits(plan.file.Content, plan.edits)
			if editErr != nil {
				return nil, editErr
			}
			plan.next = next
			plans = append(plans, plan)
		}
		sort.Slice(plans, func(i, j int) bool { return plans[i].file.Relative < plans[j].file.Relative })

		if fault := injectedFault(req.FaultPath, "commit", report, selected); fault != nil {
			return nil, fault
		}

		for _, plan := range plans {
			tmp, stageErr := stageTempFile(plan.file.Path, plan.next)
			if stageErr != nil {
				return nil, stageErr
			}
			plan.tmp = tmp
		}

		renamed := []*writePlan{}
		for _, plan := range plans {
			if renameErr := os.Rename(plan.tmp, plan.file.Path); renameErr != nil {
				for _, done := range renamed {
					_ = writeFileAtomic(done.file.Path, done.file.Content)
				}
				for _, pending := range plans {
					if pending.tmp != "" {
						_ = os.Remove(pending.tmp)
					}
				}
				return nil, &Fault{Code: "import_rename_failed", Message: "提交文件失败并已尝试回滚：" + renameErr.Error(), Path: plan.file.Relative}
			}
			renamed = append(renamed, plan)
		}

		now := time.Now()
		response := &ImportResponse{
			OperationID:  opID,
			Entry:        req.Entry,
			ImportID:     "IMP-" + opID,
			AppliedAt:    now,
			AppliedCount: len(selected),
			FileCount:    len(plans),
			Files:        []FileWriteResult{},
			Changes:      []ChangeRecord{},
		}
		for _, plan := range plans {
			afterSHA := sha256String(plan.next)
			response.Files = append(response.Files, FileWriteResult{
				Relative:     plan.file.Relative,
				Path:         plan.file.Path,
				BeforeSHA256: plan.file.SHA256,
				AfterSHA256:  afterSHA,
				Replacements: len(plan.reps),
				Bytes:        len(plan.next),
			})
			for _, r := range plan.reps {
				a.seq++
				change := &ChangeRecord{
					ID:              fmt.Sprintf("CHG-%06d", a.seq),
					OperationID:     opID,
					File:            plan.file.Path,
					RelativeFile:    plan.file.Relative,
					ReplacementID:   r.ID,
					Selector:        r.Selector,
					Property:        r.Property,
					LogicalProperty: r.LogicalProperty,
					OriginalDecl:    r.OriginalDecl,
					MigratedDecl:    r.MigratedDecl,
					Line:            r.Line,
					Status:          "applied",
					AppliedAt:       now,
					BeforeSHA256:    plan.file.SHA256,
					AfterSHA256:     afterSHA,
					Replacement:     r,
				}
				a.changes[change.ID] = change
				a.order = append(a.order, change.ID)
				response.Changes = append(response.Changes, *change)
			}
		}

		if nextReport, scanErr := ScanDirectory(req.Root); scanErr == nil {
			response.NextScan = nextReport
		}
		return response, nil
	})
	if err != nil {
		return nil, reused, err
	}
	response := raw.(*ImportResponse)
	out := *response
	out.Reused = reused
	out.Entry = req.Entry
	return &out, reused, nil
}

func (a *App) ListChanges() []ChangeRecord {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]ChangeRecord, 0, len(a.order))
	for _, id := range a.order {
		if ch, ok := a.changes[id]; ok {
			out = append(out, *ch)
		}
	}
	return out
}
