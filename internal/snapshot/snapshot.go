package snapshot

import (
	"fmt"
	"sort"
	"time"
)

type CreateSnapshotInput struct {
	Name             string `json:"name"`
	IncludeCrossPage bool   `json:"includeCrossPage"`
}

func (s *Store) CreateSnapshot(name string, includeCrossPage bool) (*Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.snapshotSeq++
	if name == "" {
		name = fmt.Sprintf("快照 %04d", s.snapshotSeq)
	}
	now := s.now()
	snapshot := &Snapshot{
		ID:               fmt.Sprintf("SNAP-%04d", s.snapshotSeq),
		Name:             name,
		CreatedAt:        now,
		CapturedRevision: s.state.Revision,
		Selection:        cloneSlice(s.state.Selection),
		Exclusions:       cloneSlice(s.state.Exclusions),
		Filter:           cloneValue(s.state.Filter),
	}
	if includeCrossPage && s.state.ActiveRunID != "" {
		if run, ok := s.runs[s.state.ActiveRunID]; ok {
			snapshot.CrossPage = &CrossCheckpoint{
				RunID:     run.ID,
				FlowID:    run.FlowID,
				Status:    run.Status,
				Steps:     cloneSlice(run.Steps),
				UpdatedAt: now,
			}
		}
	}
	s.snapshots[snapshot.ID] = snapshot
	s.snapshotOrder = append(s.snapshotOrder, snapshot.ID)
	return cloneValue(snapshot), nil
}

func (s *Store) ListSnapshots() []Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]Snapshot, 0, len(s.snapshotOrder))
	for _, id := range s.snapshotOrder {
		result = append(result, *cloneValue(s.snapshots[id]))
	}
	return result
}

func (s *Store) GetSnapshot(id string) (*Snapshot, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	snapshot, ok := s.snapshots[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, id)
	}
	return cloneValue(snapshot), nil
}

func (s *Store) Compare(baseID, targetID string) (*Comparison, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	base, ok := s.snapshots[baseID]
	if !ok {
		return nil, fmt.Errorf("%w: base snapshot %s", ErrNotFound, baseID)
	}
	target, ok := s.snapshots[targetID]
	if !ok {
		return nil, fmt.Errorf("%w: target snapshot %s", ErrNotFound, targetID)
	}
	comparison := buildComparison(base, target, s.records, s.now())
	comparison.Invalid = s.reconcileSnapshotInvalidLocked(base)
	comparison.Invalid = append(comparison.Invalid, s.reconcileSnapshotInvalidLocked(target)...)
	sort.Slice(comparison.Invalid, func(i, j int) bool {
		if comparison.Invalid[i].SnapshotID == comparison.Invalid[j].SnapshotID {
			return comparison.Invalid[i].RecordID < comparison.Invalid[j].RecordID
		}
		return comparison.Invalid[i].SnapshotID < comparison.Invalid[j].SnapshotID
	})
	comparison.Summary.InvalidRecords = len(comparison.Invalid)
	return comparison, nil
}

func (s *Store) reconcileSnapshotInvalidLocked(snapshot *Snapshot) []InvalidRecord {
	result := make([]InvalidRecord, 0)
	seen := make(map[string]struct{})
	for _, id := range snapshotReferencedIDs(snapshot) {
		key := snapshot.ID + "\x00" + id
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		record, exists := s.records[id]
		if exists && !record.Deleted {
			continue
		}
		title := ""
		reason := "快照引用的记录已删除"
		if exists {
			title = record.Title
		} else {
			reason = "快照引用的记录不存在"
		}
		invalid := s.addInvalidLocked(InvalidRecord{
			RecordID:   id,
			Title:      title,
			SnapshotID: snapshot.ID,
			Source:     "snapshot:compare",
			Reason:     reason,
			DetectedAt: s.now(),
		})
		result = append(result, invalid)
	}
	return result
}

func snapshotReferencedIDs(snapshot *Snapshot) []string {
	ids := make([]string, 0)
	for _, entry := range snapshot.Selection {
		ids = append(ids, entry.RecordID)
	}
	for _, exclusion := range snapshot.Exclusions {
		ids = append(ids, exclusion.RecordID)
	}
	return uniqueStrings(ids)
}

func buildComparison(base, target *Snapshot, records map[string]Record, now time.Time) *Comparison {
	comparison := &Comparison{
		Base:             SnapshotSideRef{SnapshotID: base.ID, Name: base.Name, Side: "base"},
		Target:           SnapshotSideRef{SnapshotID: target.ID, Name: target.Name, Side: "target"},
		GeneratedAt:      now,
		Entries:          make([]DiffEntry, 0),
		BaseExclusions:   cloneSlice(base.Exclusions),
		TargetExclusions: cloneSlice(target.Exclusions),
		BaseFilter:       cloneValue(base.Filter),
		TargetFilter:     cloneValue(target.Filter),
	}
	addSelectionDiffs(comparison, base, target, records)
	addExclusionDiffs(comparison, base, target)
	addFilterDiffs(comparison, base, target)
	addCrossPageDiffs(comparison, base, target)
	sortDiffEntries(comparison.Entries)
	comparison.Summary = summarizeDiffs(comparison.Entries, len(comparison.Invalid))
	return comparison
}

func recordLabel(records map[string]Record, id string) string {
	if record, ok := records[id]; ok && record.Title != "" {
		return record.Title
	}
	return id
}

func addSelectionDiffs(comparison *Comparison, base, target *Snapshot, records map[string]Record) {
	baseMap := selectionMap(base.Selection)
	targetMap := selectionMap(target.Selection)
	ids := unionSortedIDs(selectionIDs(base.Selection), selectionIDs(target.Selection))
	for _, id := range ids {
		_, inBase := baseMap[id]
		targetEntry, inTarget := targetMap[id]
		switch {
		case inTarget && !inBase:
			entry := targetEntry
			comparison.Entries = append(comparison.Entries, DiffEntry{
				ID:         "selection:add:" + id,
				Kind:       "selection_add",
				Category:   "selection",
				Label:      "加入选中：" + recordLabel(records, id),
				Change:     "added",
				Source:     entry.Source,
				RecordID:   id,
				Base:       nil,
				Target:     entry,
				Patch:      Patch{Op: "add_selection", RecordID: id, Entry: &entry},
				Selectable: true,
			})
		case inBase && !inTarget:
			entry := baseMap[id]
			comparison.Entries = append(comparison.Entries, DiffEntry{
				ID:         "selection:remove:" + id,
				Kind:       "selection_remove",
				Category:   "selection",
				Label:      "移除选中：" + recordLabel(records, id),
				Change:     "removed",
				Source:     entry.Source,
				RecordID:   id,
				Base:       entry,
				Target:     nil,
				Patch:      Patch{Op: "remove_selection", RecordID: id},
				Selectable: true,
			})
		}
	}
}

func addExclusionDiffs(comparison *Comparison, base, target *Snapshot) {
	baseMap := exclusionMap(base.Exclusions)
	targetMap := exclusionMap(target.Exclusions)
	ids := unionSortedIDs(exclusionIDs(base.Exclusions), exclusionIDs(target.Exclusions))
	for _, id := range ids {
		baseExclusion, inBase := baseMap[id]
		targetExclusion, inTarget := targetMap[id]
		switch {
		case inTarget && !inBase:
			exclusion := targetExclusion
			comparison.Entries = append(comparison.Entries, DiffEntry{
				ID: "exclusion:add:" + id, Kind: "exclusion_add", Category: "exclusion",
				Label: "加入排除项：" + id, Change: "added", Source: exclusion.Source, RecordID: id,
				Target: exclusion, Patch: Patch{Op: "add_exclusion", RecordID: id, Exclusion: &exclusion}, Selectable: true,
			})
		case inBase && !inTarget:
			exclusion := baseExclusion
			comparison.Entries = append(comparison.Entries, DiffEntry{
				ID: "exclusion:remove:" + id, Kind: "exclusion_remove", Category: "exclusion",
				Label: "移除排除项：" + id, Change: "removed", Source: exclusion.Source, RecordID: id,
				Base: exclusion, Patch: Patch{Op: "remove_exclusion", RecordID: id}, Selectable: true,
			})
		case baseExclusion.Reason != targetExclusion.Reason || baseExclusion.Source != targetExclusion.Source:
			exclusion := targetExclusion
			comparison.Entries = append(comparison.Entries, DiffEntry{
				ID: "exclusion:update:" + id, Kind: "exclusion_update", Category: "exclusion",
				Label: "更新排除来源/原因：" + id, Change: "updated", Source: exclusion.Source, RecordID: id,
				Base: baseExclusion, Target: exclusion,
				Patch: Patch{Op: "add_exclusion", RecordID: id, Exclusion: &exclusion}, Selectable: true,
			})
		}
	}
}

func addFilterDiffs(comparison *Comparison, base, target *Snapshot) {
	baseMap := conditionMap(base.Filter.Conditions)
	targetMap := conditionMap(target.Filter.Conditions)
	keys := unionSortedConditionKeys(base.Filter.Conditions, target.Filter.Conditions)
	for _, key := range keys {
		baseCondition, inBase := baseMap[key]
		targetCondition, inTarget := targetMap[key]
		switch {
		case inTarget && !inBase:
			condition := targetCondition
			comparison.Entries = append(comparison.Entries, filterDiff(key, "filter_set", "added", condition.Source, FilterCondition{}, condition, Patch{Op: "set_filter", Condition: &condition}))
		case inBase && !inTarget:
			condition := baseCondition
			comparison.Entries = append(comparison.Entries, filterDiff(key, "filter_remove", "removed", condition.Source, condition, FilterCondition{}, Patch{Op: "remove_filter", Condition: &FilterCondition{Key: key}}))
		case baseCondition.Value != targetCondition.Value || baseCondition.Source != targetCondition.Source:
			condition := targetCondition
			comparison.Entries = append(comparison.Entries, filterDiff(key, "filter_change", "updated", condition.Source, baseCondition, condition, Patch{Op: "set_filter", Condition: &condition}))
		}
	}
	if base.Filter.Source != target.Filter.Source {
		comparison.Entries = append(comparison.Entries, DiffEntry{
			ID: "filter:source", Kind: "filter_source", Category: "filter",
			Label: "筛选来源变化", Change: "updated", Source: target.Filter.Source,
			Base: base.Filter.Source, Target: target.Filter.Source,
			Patch: Patch{Op: "set_filter_source", FilterSource: target.Filter.Source}, Selectable: true,
		})
	}
}

func filterDiff(key, kind, change, source string, base, target FilterCondition, patch Patch) DiffEntry {
	return DiffEntry{
		ID: "filter:" + key + ":" + change, Kind: kind, Category: "filter",
		Label:  fmt.Sprintf("筛选字段 %s：%q → %q", key, base.Value, target.Value),
		Change: change, Source: source, FilterKey: key, Base: base, Target: target,
		Patch: patch, Selectable: true,
	}
}

func addCrossPageDiffs(comparison *Comparison, base, target *Snapshot) {
	if base.CrossPage == nil && target.CrossPage == nil {
		return
	}
	if base.CrossPage == nil || target.CrossPage == nil {
		comparison.Entries = append(comparison.Entries, DiffEntry{
			ID: "cross-page:checkpoint-presence", Kind: "cross_page_checkpoint", Category: "cross-page",
			Label: "跨页面环节检查点存在性变化", Change: "updated",
			Base: base.CrossPage, Target: target.CrossPage, Selectable: false,
		})
		return
	}
	baseSteps := stepMap(base.CrossPage.Steps)
	targetSteps := stepMap(target.CrossPage.Steps)
	ids := unionSortedIDs(stepIDs(base.CrossPage.Steps), stepIDs(target.CrossPage.Steps))
	for _, id := range ids {
		baseStep, inBase := baseSteps[id]
		targetStep, inTarget := targetSteps[id]
		if inBase && inTarget && baseStep.Status == targetStep.Status && baseStep.Attempts == targetStep.Attempts {
			continue
		}
		comparison.Entries = append(comparison.Entries, DiffEntry{
			ID: "cross-page:step:" + id, Kind: "cross_page_step", Category: "cross-page",
			Label: fmt.Sprintf("跨页步骤 %s 状态变化", id), Change: "updated", StepID: id,
			Base: baseStep, Target: targetStep,
			Patch:      Patch{Op: "checkpoint_step", StepID: id, StepStatus: targetStep.Status},
			Selectable: false,
		})
	}
}

func summarizeDiffs(entries []DiffEntry, invalidCount int) ComparisonSummary {
	summary := ComparisonSummary{InvalidRecords: invalidCount}
	for _, entry := range entries {
		switch entry.Kind {
		case "selection_add":
			summary.SelectionAdded++
		case "selection_remove":
			summary.SelectionRemoved++
		case "exclusion_add", "exclusion_update":
			summary.ExclusionAdded++
		case "exclusion_remove":
			summary.ExclusionRemoved++
		case "filter_set", "filter_remove", "filter_change", "filter_source":
			summary.FilterChanged++
		case "cross_page_step", "cross_page_checkpoint":
			summary.CrossPageChanged++
		}
		if entry.Selectable {
			summary.SelectableDiffs++
		}
	}
	return summary
}

func sortDiffEntries(entries []DiffEntry) {
	weight := map[string]int{"selection": 0, "exclusion": 1, "filter": 2, "cross-page": 3}
	sort.SliceStable(entries, func(i, j int) bool {
		if weight[entries[i].Category] != weight[entries[j].Category] {
			return weight[entries[i].Category] < weight[entries[j].Category]
		}
		return entries[i].ID < entries[j].ID
	})
}

func selectionIDs(entries []SelectionEntry) []string {
	result := make([]string, 0, len(entries))
	for _, entry := range entries {
		result = append(result, entry.RecordID)
	}
	return result
}

func selectionMap(entries []SelectionEntry) map[string]SelectionEntry {
	result := make(map[string]SelectionEntry, len(entries))
	for _, entry := range entries {
		result[entry.RecordID] = entry
	}
	return result
}

func exclusionIDs(entries []Exclusion) []string {
	result := make([]string, 0, len(entries))
	for _, entry := range entries {
		result = append(result, entry.RecordID)
	}
	return result
}

func exclusionMap(entries []Exclusion) map[string]Exclusion {
	result := make(map[string]Exclusion, len(entries))
	for _, entry := range entries {
		result[entry.RecordID] = entry
	}
	return result
}

func conditionMap(conditions []FilterCondition) map[string]FilterCondition {
	result := make(map[string]FilterCondition, len(conditions))
	for _, condition := range conditions {
		result[condition.Key] = condition
	}
	return result
}

func unionSortedConditionKeys(left, right []FilterCondition) []string {
	return unionSortedIDs(conditionKeys(left), conditionKeys(right))
}

func conditionKeys(conditions []FilterCondition) []string {
	result := make([]string, 0, len(conditions))
	for _, condition := range conditions {
		result = append(result, condition.Key)
	}
	return result
}

func stepIDs(steps []CrossStep) []string {
	result := make([]string, 0, len(steps))
	for _, step := range steps {
		result = append(result, step.ID)
	}
	return result
}

func stepMap(steps []CrossStep) map[string]CrossStep {
	result := make(map[string]CrossStep, len(steps))
	for _, step := range steps {
		result[step.ID] = step
	}
	return result
}

func unionSortedIDs(left, right []string) []string {
	seen := make(map[string]struct{})
	result := make([]string, 0)
	for _, id := range append(append([]string{}, left...), right...) {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		result = append(result, id)
	}
	sort.Strings(result)
	return result
}
