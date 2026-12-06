package snapshot

import "time"

type DemoSeed struct {
	SnapshotA *Snapshot `json:"snapshotA"`
	SnapshotB *Snapshot `json:"snapshotB"`
	Run       *CrossRun `json:"run"`
}

func (s *Store) ReplaceFilter(filter Filter) State {
	s.mu.Lock()
	defer s.mu.Unlock()
	if filter.UpdatedAt.IsZero() {
		filter.UpdatedAt = s.now()
	}
	s.state.Filter = filter
	s.state.Revision++
	s.state.UpdatedAt = s.now()
	return cloneValue(s.state)
}

func (s *Store) ReplaceExclusions(exclusions []Exclusion) State {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for index := range exclusions {
		if exclusions[index].CreatedAt.IsZero() {
			exclusions[index].CreatedAt = now
		}
		if record, ok := s.records[exclusions[index].RecordID]; ok {
			exclusions[index].PageID = record.PageID
		}
	}
	s.state.Exclusions = cloneSlice(exclusions)
	s.state.Revision++
	s.state.UpdatedAt = now
	return cloneValue(s.state)
}

func (s *Store) SeedDemo() (*DemoSeed, error) {
	now := s.Now()
	baseline := []SelectionEntry{
		{RecordID: "REC-1001", PageID: "page-1", Source: "page-tab:page-1", SelectedAt: now},
		{RecordID: "REC-1002", PageID: "page-1", Source: "page-tab:page-1", SelectedAt: now},
		{RecordID: "REC-2001", PageID: "page-2", Source: "page-tab:page-2", SelectedAt: now},
		{RecordID: "REC-9001", PageID: "page-1", Source: "historical:snapshot-a-before-delete", SelectedAt: now},
	}
	s.SetSelection(baseline)
	s.ReplaceExclusions([]Exclusion{{RecordID: "REC-1003", Reason: "重复联系人，不进入本次选择", Source: "manual:exclude", PageID: "page-1", CreatedAt: now}})
	s.ReplaceFilter(demoFilterA(now))
	snapshotA, err := s.CreateSnapshot("快照 A · 第一页基线", false)
	if err != nil {
		return nil, err
	}
	if _, err := s.Compare(snapshotA.ID, snapshotA.ID); err != nil {
		return nil, err
	}

	crossSelection := []SelectionEntry{
		{RecordID: "REC-1001", PageID: "page-1", Source: "snapshot-a:page-1", SelectedAt: now},
		{RecordID: "REC-1002", PageID: "page-1", Source: "snapshot-a:page-1", SelectedAt: now},
		{RecordID: "REC-2001", PageID: "page-2", Source: "snapshot-a:page-2", SelectedAt: now},
		{RecordID: "REC-2002", PageID: "page-2", Source: "cross-page:added-page-2", SelectedAt: now},
		{RecordID: "REC-3001", PageID: "page-3", Source: "cross-page:added-page-3", SelectedAt: now},
		{RecordID: "REC-3002", PageID: "page-3", Source: "cross-page:added-page-3", SelectedAt: now},
	}
	s.SetSelection(crossSelection)
	s.ReplaceExclusions([]Exclusion{
		{RecordID: "REC-1003", Reason: "重复联系人，不进入本次选择", Source: "manual:exclude", PageID: "page-1", CreatedAt: now},
		{RecordID: "REC-2004", Reason: "归档订单需人工排除", Source: "cross-page:exclude", PageID: "page-2", CreatedAt: now},
	})
	s.ReplaceFilter(demoFilterB(now))
	run, err := s.CreateRun(CreateRunRequest{
		Name:       "种子跨页面环节 · 校验步骤一次失败",
		FailStepID: "validate-selection",
		FaultMode:  FaultOnce,
	})
	if err != nil {
		return nil, err
	}
	snapshotB, err := s.CreateSnapshot("快照 B · 跨页筛选与环节检查点", true)
	if err != nil {
		return nil, err
	}

	liveSelection := append(cloneSlice(crossSelection), SelectionEntry{
		RecordID: "REC-3004", PageID: "page-3", Source: "manual:outside-snapshot-current", SelectedAt: now,
	})
	s.SetSelection(liveSelection)
	s.ReplaceFilter(demoFilterB(now))
	return &DemoSeed{SnapshotA: snapshotA, SnapshotB: snapshotB, Run: run}, nil
}

func (s *Store) ResetDemo() (*DemoSeed, error) {
	s.mu.Lock()
	s.records = make(map[string]Record)
	s.state = State{InvalidRecords: []InvalidRecord{}}
	s.snapshots = make(map[string]*Snapshot)
	s.snapshotOrder = nil
	s.runs = make(map[string]*CrossRun)
	s.runOrder = nil
	s.faults = make(map[string]FaultConfig)
	s.receipts = make(map[string]*RestoreResult)
	s.snapshotSeq = 0
	s.restoreSeq = 0
	s.runSeq = 0
	s.seedRecords()
	s.seedCurrentState()
	s.mu.Unlock()
	return s.SeedDemo()
}

func DemoTime() time.Time { return time.Now().UTC() }
