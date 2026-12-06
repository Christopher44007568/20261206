package main

import (
	"context"
	"fmt"
	"strings"
	"time"
)

func (a *App) Preview(req PreviewRequest) (*PreviewEnvelope, bool, error) {
	return a.PreviewContext(context.Background(), req)
}

func (a *App) PreviewContext(ctx context.Context, req PreviewRequest) (*PreviewEnvelope, bool, error) {
	req.Entry = normalizeEntry(req.Entry)
	if strings.TrimSpace(req.Root) == "" {
		req.Root = DefaultRoot()
	}
	opID := ensureOperationID("PREVIEW", req.OperationID)
	key := "preview:" + opID
	base := MigrationRecord{
		Kind:        "preview",
		OperationID: opID,
		Entry:       req.Entry,
		Root:        req.Root,
	}
	raw, reused, err := a.Ledger.Do(key, base, func() (any, error) {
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
		if fault := injectedFault(req.FaultPath, "scan", report, nil); fault != nil {
			fault.Details = map[string]string{"optionalSummary": fmt.Sprintf("files=%d replacements=%d", report.Summary.Files, report.Summary.Replacements)}
			return nil, fault
		}
		if fault := injectedFault(req.FaultPath, "analyze", report, nil); fault != nil {
			fault.Details = map[string]string{"optionalSummary": fmt.Sprintf("files=%d replacements=%d", report.Summary.Files, report.Summary.Replacements)}
			return nil, fault
		}
		return &PreviewEnvelope{OperationID: opID, Entry: req.Entry, Report: report}, nil
	})
	if err != nil {
		return nil, reused, err
	}
	envelope := raw.(*PreviewEnvelope)
	out := *envelope
	out.Reused = reused
	out.Entry = req.Entry
	return &out, reused, nil
}

func injectedFault(faultPath, stage string, report *ScanReport, selected []Replacement) *Fault {
	path := strings.TrimSpace(faultPath)
	if path == "" {
		return nil
	}
	if path == stage || path == "stage:"+stage {
		return &Fault{
			Code:    "injected_" + stage + "_fault",
			Message: "故障路径 " + path + " 在 " + stage + " 阶段返回可选失败结果",
			Stage:   stage,
			Path:    path,
		}
	}
	if strings.HasPrefix(path, "stage:") {
		target := strings.TrimPrefix(path, "stage:")
		if target == stage {
			return &Fault{
				Code:    "injected_stage_fault",
				Message: "已按故障路径在 " + stage + " 阶段注入失败",
				Stage:   stage,
				Path:    path,
			}
		}
	}
	if report == nil {
		return nil
	}
	for _, file := range report.Files {
		if !pathMatchesFault(path, file.Relative, file.Path) {
			continue
		}
		if selected != nil {
			matched := false
			for _, r := range selected {
				if r.File == file.Path {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}
		return &Fault{
			Code:    "fault_path_blocked",
			Message: "故障路径命中 " + file.Relative + "；失败路径在写入前终止，目标文件保持不变",
			Stage:   stage,
			Path:    file.Relative,
			Details: map[string]string{"sha256": file.SHA256},
		}
	}
	return nil
}
