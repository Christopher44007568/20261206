package copyqueue

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"
)

var (
	ErrNotFound        = errors.New("copyqueue: resource not found")
	ErrVersionConflict = errors.New("copyqueue: item version conflict")
	ErrInvalidRequest  = errors.New("copyqueue: invalid request")
)

type Service struct {
	mu         sync.Mutex
	now        func() time.Time
	resources  map[string]PageResource
	items      map[string]*QueueItem
	drafts     map[string]*TemporaryDraft
	versions   []*VersionSnapshot
	history    []HistoryEntry
	operations map[string]*Operation

	stateVersion int64
	historySeq   int64
	versionSeq   int
	operationSeq int
	lockSeq      int
	pageRevision int
}

func NewService() *Service {
	return NewServiceWithClock(time.Now)
}

func NewServiceWithClock(now func() time.Time) *Service {
	if now == nil {
		now = time.Now
	}
	s := &Service{
		now:          now,
		resources:    make(map[string]PageResource),
		items:        make(map[string]*QueueItem),
		drafts:       make(map[string]*TemporaryDraft),
		operations:   make(map[string]*Operation),
		pageRevision: 3,
	}
	s.bootstrap()
	return s
}

func (s *Service) ClockNow() time.Time { return s.now() }

func cloneJSON[T any](input T) T {
	var output T
	data, err := json.Marshal(input)
	if err != nil {
		panic(fmt.Sprintf("clone queue state: %v", err))
	}
	if err := json.Unmarshal(data, &output); err != nil {
		panic(fmt.Sprintf("decode queue state: %v", err))
	}
	return output
}

func NormalizeAPIVersion(version string) string {
	switch version {
	case APIVersionV1, "1":
		return APIVersionV1
	default:
		return CurrentAPIVersion
	}
}

func responseVersionFor(apiVersion string) string {
	if apiVersion == APIVersionV1 {
		return ResponseVersionV1
	}
	return ResponseVersionV2
}

func (s *Service) addHistoryLocked(action, actor, summary string) HistoryEntry {
	s.historySeq++
	entry := HistoryEntry{
		Sequence: s.historySeq,
		ID:       fmt.Sprintf("hist-%04d", s.historySeq),
		At:       s.now(),
		Action:   action,
		Actor:    actor,
		Summary:  summary,
	}
	s.history = append(s.history, entry)
	return entry
}

func (s *Service) Resources() []PageResource {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]PageResource, 0, len(s.resources))
	for _, resource := range s.resources {
		out = append(out, resource)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return cloneJSON(out)
}

func (s *Service) Drafts() []TemporaryDraft {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.draftsSortedLocked()
}

func (s *Service) History() []HistoryEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneJSON(s.history)
}

func (s *Service) Versions() []VersionSummary {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.versionSummariesLocked()
}

func (s *Service) GetOperation(id string) (*Operation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	op, ok := s.operations[id]
	if !ok {
		return nil, fmt.Errorf("%w: operation %s", ErrNotFound, id)
	}
	return cloneJSON(op), nil
}

func (s *Service) List(apiVersion string) QueueView {
	apiVersion = NormalizeAPIVersion(apiVersion)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.wakeDueDeferredLocked(s.now())
	return s.buildViewLocked(apiVersion, s.now())
}

func (s *Service) buildViewLocked(apiVersion string, now time.Time) QueueView {
	all := make([]QueueItem, 0, len(s.items))
	for _, item := range s.items {
		all = append(all, cloneJSON(*item))
	}
	activeSource := make([]QueueItem, 0, len(all))
	deferredSource := make([]QueueItem, 0)
	for _, item := range all {
		if IsDeferredActive(item, now) {
			deferredSource = append(deferredSource, item)
		} else {
			activeSource = append(activeSource, item)
		}
	}
	active := SortActive(activeSource)
	deferred := SortDeferred(deferredSource, now)
	if active == nil {
		active = []QueueItem{}
	}
	if deferred == nil {
		deferred = []QueueItem{}
	}
	drafts := s.draftsSortedLocked()
	conflicts := SummarizeConflicts(all)
	if conflicts == nil {
		conflicts = []Conflict{}
	}
	history := cloneJSON(s.history)
	if history == nil {
		history = []HistoryEntry{}
	}
	versions := s.versionSummariesLocked()
	operations := s.operationsSortedLocked()
	if operations == nil {
		operations = []Operation{}
	}
	hash := s.stateHashLocked()

	counts := QueueCounts{
		Total:      len(all),
		Active:     len(active),
		Deferred:   len(deferred),
		Drafts:     len(drafts),
		Resources:  len(s.resources),
		History:    len(history),
		Versions:   len(versions),
		Operations: len(operations),
	}
	for _, item := range all {
		if item.Locked {
			counts.Locked++
		}
		counts.Conflicts += len(item.Conflicts)
		if item.RecheckRequired {
			counts.Recheck++
		}
	}

	return QueueView{
		APIVersion:      apiVersion,
		ResponseVersion: responseVersionFor(apiVersion),
		ResultVersion:   ResultVersion(apiVersion, s.stateVersion, hash),
		Feature:         FeatureName,
		GeneratedAt:     now,
		StateVersion:    s.stateVersion,
		PageRevision:    s.pageRevision,
		Active:          active,
		Deferred:        deferred,
		Items:           orEmptyQueueItems(SortActive(all)),
		Drafts:          drafts,
		Conflicts:       conflicts,
		History:         history,
		Versions:        versions,
		Operations:      operations,
		Counts:          counts,
		Weights: ScoreComponents{
			Visit: WeightVisit, Visibility: WeightVisibility,
			Importance: WeightImportance, Deadline: WeightDeadline,
			Weighted: 1, Score: 100,
		},
	}
}

func orEmptyQueueItems(items []QueueItem) []QueueItem {
	if items == nil {
		return []QueueItem{}
	}
	return items
}

func (s *Service) draftsSortedLocked() []TemporaryDraft {
	out := make([]TemporaryDraft, 0, len(s.drafts))
	for _, draft := range s.drafts {
		out = append(out, cloneJSON(*draft))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].TaskID < out[j].TaskID })
	return out
}

func (s *Service) versionSummariesLocked() []VersionSummary {
	out := make([]VersionSummary, 0, len(s.versions))
	for index, snapshot := range s.versions {
		out = append(out, VersionSummary{
			ID:         snapshot.ID,
			Label:      snapshot.Label,
			Kind:       snapshot.Kind,
			CreatedAt:  snapshot.CreatedAt,
			StateHash:  snapshot.StateHash,
			ItemCount:  snapshot.ItemCount,
			DraftCount: snapshot.DraftCount,
			Current:    index == len(s.versions)-1,
		})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}

func (s *Service) operationsSortedLocked() []Operation {
	out := make([]Operation, 0, len(s.operations))
	for _, op := range s.operations {
		out = append(out, cloneJSON(*op))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}

func (s *Service) findItemLocked(id string) (*QueueItem, error) {
	item, ok := s.items[id]
	if !ok {
		return nil, fmt.Errorf("%w: queue item %s", ErrNotFound, id)
	}
	return item, nil
}

func (s *Service) findItemByTaskLocked(taskID string) (*QueueItem, error) {
	for _, item := range s.items {
		if item.TaskID == taskID {
			return item, nil
		}
	}
	return nil, fmt.Errorf("%w: task %s", ErrNotFound, taskID)
}

func (s *Service) wakeDueDeferredLocked(now time.Time) {
	for _, item := range s.items {
		if item.DeferredUntil != nil && !item.DeferredUntil.After(now) {
			until := *item.DeferredUntil
			item.DeferredUntil = nil
			item.DeferReason = ""
			item.ItemVersion++
			item.UpdatedAt = now
			s.addHistoryLocked("defer_wake", "queue-scheduler",
				fmt.Sprintf("延后到期，%s 已回到活动队列（原定 %s）", item.ID, until.Format(time.RFC3339)))
		}
	}
}
