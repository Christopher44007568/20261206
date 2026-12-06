package snapshot

import (
	"fmt"
	"sort"
	"time"
)

func (s *Store) executeStepLocked(run *CrossRun, step *CrossStep) (*StepDetail, error) {
	if fault, ok := s.faults[step.ID]; ok {
		if fault.Mode == FaultPersistent {
			return nil, fmt.Errorf("持续性故障：%s 未执行成功", step.Name)
		}
		delete(s.faults, step.ID)
		return nil, fmt.Errorf("一次性故障：%s 注入失败，重试时将只执行未成功步骤", step.Name)
	}
	if run.Sample == "empty" {
		return emptyStepDetail(step.ID), nil
	}

	excluded := make(map[string]bool, len(run.Exclusions))
	for _, exclusion := range run.Exclusions {
		excluded[exclusion.RecordID] = true
	}
	selectedIDs := make([]string, 0, len(run.Selection))
	for _, entry := range run.Selection {
		selectedIDs = append(selectedIDs, entry.RecordID)
	}

	switch step.ID {
	case "collect-page-1", "collect-page-2", "collect-page-3":
		items := make([]StepItem, 0)
		for _, id := range selectedIDs {
			record, ok := s.records[id]
			if !ok || record.Deleted || excluded[id] || record.PageID != step.PageID {
				continue
			}
			items = append(items, stepItem(record, "collected"))
		}
		sortStepItems(items)
		return detailForItems(step.ID, items, fmt.Sprintf("%s完成：保留 %d 条有效候选明细", step.Name, len(items))), nil

	case "merge-dedupe":
		ids := make([]string, 0)
		for _, stepID := range []string{"collect-page-1", "collect-page-2", "collect-page-3"} {
			if detail := findStepDetail(run, stepID); detail != nil {
				ids = append(ids, detail.ItemIDs...)
			}
		}
		ids = uniqueStrings(ids)
		items := make([]StepItem, 0, len(ids))
		for _, id := range ids {
			if record, ok := s.records[id]; ok {
				items = append(items, stepItem(record, "merged"))
			} else {
				items = append(items, StepItem{ID: id, Title: id, PageID: "unknown", Value: "missing"})
			}
		}
		sortStepItems(items)
		return detailForItems(step.ID, items, fmt.Sprintf("跨页合并去重完成：%d 条唯一记录", len(items))), nil

	case "validate-selection":
		merged := findStepDetail(run, "merge-dedupe")
		ids := []string{}
		if merged != nil {
			ids = merged.ItemIDs
		}
		items := make([]StepItem, 0, len(ids))
		valid := 0
		for _, id := range ids {
			record, ok := s.records[id]
			switch {
			case !ok:
				items = append(items, StepItem{ID: id, Title: id, Value: "invalid_missing"})
			case record.Deleted:
				items = append(items, stepItem(record, "invalid_deleted"))
			case excluded[id]:
				items = append(items, stepItem(record, "excluded"))
			default:
				items = append(items, stepItem(record, "valid"))
				valid++
			}
		}
		sortStepItems(items)
		return detailForItems(step.ID, items, fmt.Sprintf("有效性校验完成：%d 条有效，%d 条需关注", valid, len(items)-valid)), nil

	case "build-result":
		validated := findStepDetail(run, "validate-selection")
		items := make([]StepItem, 0)
		if validated != nil {
			for _, item := range validated.Items {
				if item.Value == "valid" {
					items = append(items, item)
				}
			}
		}
		sortStepItems(items)
		return detailForItems(step.ID, items, fmt.Sprintf("跨页面环节结果已生成：保留 %d 条成功明细", len(items))), nil

	default:
		return nil, fmt.Errorf("unknown cross-page step: %s", step.ID)
	}
}

func stepItem(record Record, value string) StepItem {
	return StepItem{ID: record.ID, Title: record.Title, PageID: record.PageID, Value: value}
}

func detailForItems(stepID string, items []StepItem, message string) *StepDetail {
	itemIDs := make([]string, 0, len(items))
	for _, item := range items {
		itemIDs = append(itemIDs, item.ID)
	}
	return &StepDetail{
		StepID:  stepID,
		Count:   len(items),
		Empty:   len(items) == 0,
		Message: message,
		ItemIDs: itemIDs,
		Items:   items,
	}
}

func emptyStepDetail(stepID string) *StepDetail {
	return &StepDetail{
		StepID:  stepID,
		Count:   0,
		Empty:   true,
		Message: "空结果样例：本步骤返回空明细，可重复测试",
		ItemIDs: []string{},
		Items:   []StepItem{},
	}
}

func findStepDetail(run *CrossRun, stepID string) *StepDetail {
	for _, step := range run.Steps {
		if step.ID == stepID {
			return step.Detail
		}
	}
	return nil
}

func sortStepItems(items []StepItem) {
	sort.SliceStable(items, func(i, j int) bool { return items[i].ID < items[j].ID })
}

func NewEmptySample() EmptySample {
	now := time.Now().UTC()
	steps := CrossPageStepDefinitions()
	executed := make([]string, 0, len(steps))
	for index := range steps {
		timestamp := now
		steps[index].Status = StepSucceeded
		steps[index].Attempts = 1
		steps[index].StartedAt = &timestamp
		steps[index].CompletedAt = &timestamp
		steps[index].Detail = emptyStepDetail(steps[index].ID)
		executed = append(executed, steps[index].ID)
	}
	run := CrossRun{
		ID:              "EMPTY-SAMPLE-0001",
		FlowID:          CrossPageFlowID,
		Sample:          "empty",
		Steps:           steps,
		Status:          RunSucceeded,
		CreatedAt:       now,
		UpdatedAt:       now,
		ExecutedStepIDs: executed,
	}
	return EmptySample{
		SampleID:    "empty-cross-page-result-v1",
		Repeatable:  true,
		GeneratedAt: now,
		FlowID:      CrossPageFlowID,
		Result:      run,
	}
}
