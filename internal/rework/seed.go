package rework

import "time"

func fixedTime(day int, hour, minute int) time.Time {
	return time.Date(2026, 12, day, hour, minute, 0, 0, time.UTC)
}

func seedState() *State {
	confirmedAt := fixedTime(6, 2, 10)
	checkpoints := []Checkpoint{
		{
			ID: "cp-rework-001", ObjectID: ObjectID, Label: "初次受理检查点", Source: "manual",
			CreatedAt: fixedTime(5, 18, 0),
			Selections: []Selection{
				{Key: "disposition", Label: "重环节处置", Value: "return-for-supplement", Status: "draft", Revision: 1, CreatedAt: fixedTime(5, 18, 5), UpdatedAt: fixedTime(5, 18, 5)},
				{Key: "evidence", Label: "附件核对方式", Value: "reference-audit", Status: "draft", Revision: 1, CreatedAt: fixedTime(5, 18, 6), UpdatedAt: fixedTime(5, 18, 6)},
			},
		},
		{
			ID: "cp-rework-002", ObjectID: ObjectID, Label: "重置保护评审检查点", Source: "system",
			CreatedAt: fixedTime(6, 1, 30),
			Selections: []Selection{
				{Key: "disposition", Label: "重环节处置", Value: "protect-reset-snapshot", Status: "draft", Revision: 2, CreatedAt: fixedTime(6, 1, 31), UpdatedAt: fixedTime(6, 1, 31)},
				{Key: "evidence", Label: "附件核对方式", Value: "group-refs-together", Status: "draft", Revision: 2, CreatedAt: fixedTime(6, 1, 32), UpdatedAt: fixedTime(6, 1, 32)},
				{Key: "resetPolicy", Label: "重置保护策略", Value: "confirm-inventory-snapshot-undo", Status: "confirmed", Revision: 3, CreatedAt: fixedTime(6, 2, 1), UpdatedAt: confirmedAt, ConfirmedAt: &confirmedAt},
			},
		},
	}
	currentSelections := []Selection{
		{Key: "disposition", Label: "重环节处置", Value: "protect-reset-snapshot", Status: "draft", SurfaceID: "surface-main", Revision: 3, CreatedAt: fixedTime(6, 1, 31), UpdatedAt: fixedTime(6, 6, 40)},
		{Key: "evidence", Label: "附件核对方式", Value: "group-refs-together", Status: "draft", Revision: 2, CreatedAt: fixedTime(6, 1, 32), UpdatedAt: fixedTime(6, 1, 32)},
		{Key: "resetPolicy", Label: "重置保护策略", Value: "confirm-inventory-snapshot-undo", Status: "confirmed", Revision: 4, CreatedAt: fixedTime(6, 2, 1), UpdatedAt: confirmedAt, ConfirmedAt: &confirmedAt},
		{Key: "basisNote", Label: "检查点依据批注", Value: "双界面并发改动演练前的状态依据", Status: "draft", SurfaceID: "surface-checkpoint", Revision: 1, CreatedAt: fixedTime(6, 6, 45), UpdatedAt: fixedTime(6, 6, 45)},
	}
	oldArchive := Archive{
		ID: "arc-rework-001", ObjectID: ObjectID, Reason: "checkpoint-advance",
		SourceCheckpointID: "cp-rework-001", TargetCheckpointID: "cp-rework-002",
		ArchivedAt: fixedTime(6, 1, 35), Version: 2,
		Selections: checkpoints[0].Selections,
		Events:     []Event{{ID: "evt-seed-archive", At: fixedTime(6, 1, 35), Type: "result-archived", Message: "进入 cp-rework-002 时归档旧结果"}},
	}
	st := &State{
		ObjectID: ObjectID, Version: 4, CheckpointID: "cp-rework-002",
		Selections: currentSelections, Checkpoints: checkpoints, Archives: []Archive{oldArchive},
		Operations: []Operation{},
		Events: []Event{
			{ID: "evt-seed-checkpoint", At: fixedTime(6, 1, 30), Type: "checkpoint-created", Message: "已创建重置保护评审检查点"},
			{ID: "evt-seed-confirm", At: confirmedAt, Type: "selection-confirmed", Message: "已确认重置保护策略，后续检查点回退不得改写"},
		},
	}
	s := &Service{state: st}
	s.recomputeBasisLocked()
	return st
}
