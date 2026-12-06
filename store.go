package main

import (
	"fmt"
	"sync"
	"time"
)

func nowStamp() string { return time.Now().Format(time.RFC3339) }

func dateStamp() string { return time.Now().Format("20060102") }

// Store 是进程内数据服务：记录、事务、暂存、批次历史与幂等表。
// 所有方法假定调用方持有 mu（Service 统一加锁）。
type Store struct {
	mu sync.Mutex

	scenarioKey string
	faults      FaultConfig

	records     map[string]*Record
	recordOrder []string

	tasks     map[string]*BatchTask
	taskOrder []string

	stashes map[string]*StashEntry
	batches []*BatchRecord
	idem    map[string]*BatchRecord

	taskSeq   int
	batchSeq  int
	stashSeq  int
	reportSeq int
	traceSeq  int
}

func NewStore() *Store {
	s := &Store{
		records: make(map[string]*Record),
		tasks:   make(map[string]*BatchTask),
		stashes: make(map[string]*StashEntry),
		idem:    make(map[string]*BatchRecord),
	}
	s.Reset("standard")
	return s
}

// Lock/Unlock 供 Service 在一个业务操作内保持整体一致。
func (s *Store) Lock()   { s.mu.Lock() }
func (s *Store) Unlock() { s.mu.Unlock() }

// Reset 切换场景或重置演示：重建种子数据并清空事务/暂存/批次/幂等。
func (s *Store) Reset(scenarioKey string) Scenario {
	sc, ok := scenarioByKey(scenarioKey)
	if !ok {
		sc = scenarioList[0]
		scenarioKey = sc.Key
	}
	s.scenarioKey = scenarioKey
	s.faults = sc.Faults
	s.records = make(map[string]*Record)
	s.recordOrder = nil
	for _, r := range seedRecords() {
		s.records[r.BizNo] = r
		s.recordOrder = append(s.recordOrder, r.BizNo)
	}
	s.tasks = make(map[string]*BatchTask)
	s.taskOrder = nil
	s.stashes = make(map[string]*StashEntry)
	s.batches = nil
	s.idem = make(map[string]*BatchRecord)
	s.taskSeq = 0
	s.batchSeq = 0
	s.stashSeq = 0
	s.reportSeq = 0
	s.traceSeq = 0
	return sc
}

func (s *Store) ScenarioKey() string     { return s.scenarioKey }
func (s *Store) Faults() FaultConfig     { return s.faults }
func (s *Store) SetFaults(f FaultConfig) { s.faults = f }

func (s *Store) nextTaskID() string {
	s.taskSeq++
	return fmt.Sprintf("TASK-%s-%04d", dateStamp(), s.taskSeq)
}

func (s *Store) nextBatchID() string {
	s.batchSeq++
	return fmt.Sprintf("BATCH-%s-%04d", dateStamp(), s.batchSeq)
}

func (s *Store) nextStashID() string {
	s.stashSeq++
	return fmt.Sprintf("STASH-%04d", s.stashSeq)
}

func (s *Store) nextReportID() string {
	s.reportSeq++
	return fmt.Sprintf("RPT-%s-%04d", dateStamp(), s.reportSeq)
}

func (s *Store) nextTraceID() string {
	s.traceSeq++
	return fmt.Sprintf("TR-%s-%04d", dateStamp(), s.traceSeq)
}

func (s *Store) Records() []*Record {
	out := make([]*Record, 0, len(s.recordOrder))
	for _, bizNo := range s.recordOrder {
		if r, ok := s.records[bizNo]; ok {
			out = append(out, r)
		}
	}
	return out
}

func (s *Store) Record(bizNo string) (*Record, bool) {
	r, ok := s.records[bizNo]
	return r, ok
}

// BumpVersion 模拟另一个视图/进程并发修改记录，返回新版本。
func (s *Store) BumpVersion(bizNo string) (*Record, error) {
	r, ok := s.records[bizNo]
	if !ok {
		return nil, ErrNotFound(CodeRecordNotFound, "记录不存在："+bizNo)
	}
	r.Version++
	r.UpdatedAt = nowStamp()
	return r, nil
}

func snapshotFields(r *Record) map[string]string {
	out := make(map[string]string, len(r.Fields))
	for k, v := range r.Fields {
		out[k] = v
	}
	return out
}

// CreateTask 生成新任务号并固化“原选择 + 原记录值 + 原版本”快照。
// 旧数据重放时 oldTaskNo 仅作来源记录，绝不复用旧任务号。
func (s *Store) CreateTask(source, oldTaskNo, scenario string, selection []string) *BatchTask {
	taskID := s.nextTaskID()
	now := nowStamp()
	t := &BatchTask{
		TaskID:            taskID,
		OldTaskNo:         oldTaskNo,
		Source:            source,
		Scenario:          scenario,
		Phase:             PhaseSelecting,
		Selection:         append([]string(nil), selection...),
		OriginalSelection: append([]string(nil), selection...),
		OriginalValues:    make(map[string]map[string]string),
		OriginalVersions:  make(map[string]int),
		Items:             make(map[string]*TaskItem),
		TraceID:           s.nextTraceID(),
		CreatedAt:         now,
		UpdatedAt:         now,
	}
	for _, bizNo := range selection {
		r, ok := s.records[bizNo]
		if !ok || r.Deleted {
			continue
		}
		t.OriginalValues[bizNo] = snapshotFields(r)
		t.OriginalVersions[bizNo] = r.Version
		t.Items[bizNo] = &TaskItem{
			OwnerType:   OwnerTypeRecord,
			OwnerID:     bizNo,
			BizNo:       bizNo,
			BaseVersion: r.Version,
			Changes:     map[string]string{},
		}
		t.ItemOrder = append(t.ItemOrder, bizNo)
	}
	s.tasks[taskID] = t
	s.taskOrder = append(s.taskOrder, taskID)
	s.appendEvent(t, "create", CodeOK, "创建批量编辑事务，任务号 "+taskID, "")
	return t
}

func (s *Store) Task(taskID string) (*BatchTask, bool) {
	t, ok := s.tasks[taskID]
	return t, ok
}

func (s *Store) Tasks() []*BatchTask {
	out := make([]*BatchTask, 0, len(s.taskOrder))
	for _, id := range s.taskOrder {
		if t, ok := s.tasks[id]; ok {
			out = append(out, t)
		}
	}
	return out
}

func (s *Store) appendEvent(t *BatchTask, step, code, msg, batchID string) {
	ev := TimelineEvent{
		Seq:     len(t.Events) + 1,
		At:      nowStamp(),
		Step:    step,
		Code:    code,
		Message: msg,
		TaskID:  t.TaskID,
		BatchID: batchID,
	}
	t.Events = append(t.Events, ev)
	t.UpdatedAt = ev.At
}

// StashKey 暂存内容按“事务 + 所属对象”唯一归属。
func StashKey(taskID, ownerID string) string { return taskID + "|" + ownerID }

func (s *Store) UpsertStash(taskID, view, ownerType, ownerID, bizNo string, changes map[string]string) *StashEntry {
	key := StashKey(taskID, ownerID)
	entry := &StashEntry{
		StashID:   s.nextStashID(),
		TaskID:    taskID,
		View:      view,
		OwnerType: ownerType,
		OwnerID:   ownerID,
		BizNo:     bizNo,
		Changes:   cloneStringMap(changes),
		SavedAt:   nowStamp(),
	}
	if old, ok := s.stashes[key]; ok {
		entry.StashID = old.StashID
		entry.SavedAt = old.SavedAt // 保留首次暂存时间
	}
	s.stashes[key] = entry
	return entry
}

func (s *Store) StashesForTask(taskID string) []*StashEntry {
	out := []*StashEntry{}
	for _, e := range s.stashes {
		if e.TaskID == taskID {
			out = append(out, e)
		}
	}
	return out
}

func (s *Store) ClearStashes(taskID string) {
	for key, e := range s.stashes {
		if e.TaskID == taskID {
			delete(s.stashes, key)
		}
	}
}

func (s *Store) Batches() []*BatchRecord { return s.batches }

func cloneStringMap(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}
