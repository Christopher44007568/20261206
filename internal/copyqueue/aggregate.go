package copyqueue

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

func itemIDForKey(textKey string) string {
	return "q-" + strings.TrimPrefix(textKey, "txt-")
}

func (s *Service) mergeResourcesAsSourcesLocked(resources []PageResource, now time.Time) {
	sources := make([]Source, 0, len(resources))
	for _, resource := range resources {
		sources = append(sources, sourceFromResource(resource, now))
	}
	s.mergeSourcesLocked(sources, now)
}

func (s *Service) mergeSourcesLocked(sources []Source, now time.Time) {
	for _, source := range sources {
		key := TextKey(source.NormalizedText, source.SourceLanguage)
		item := s.findItemByTextKeyLocked(key)
		if item == nil {
			item = &QueueItem{
				ID:             itemIDForKey(key),
				TextKey:        key,
				TaskID:         taskIDForResource(source.ResourceID),
				SourceLanguage: source.SourceLanguage,
				TargetLanguage: DefaultTargetLanguage,
				Text:           source.Text,
				NormalizedText: source.NormalizedText,
				ContentHash:    source.ContentHash,
				Sources:        []Source{},
				ContentStatus:  ContentVerified,
				ItemVersion:    1,
				CreatedAt:      now,
			}
			s.items[item.ID] = item
		}
		if !sourceExists(item.Sources, source.ID) {
			item.Sources = append(item.Sources, source)
		} else {
			for index := range item.Sources {
				if item.Sources[index].ID == source.ID {
					item.Sources[index] = source
					break
				}
			}
		}
	}
	for _, item := range s.items {
		s.aggregateItemLocked(item, now)
	}
}

func (s *Service) findItemByTextKeyLocked(key string) *QueueItem {
	for _, item := range s.items {
		if item.TextKey == key {
			return item
		}
	}
	return nil
}

func sourceExists(sources []Source, id string) bool {
	for _, source := range sources {
		if source.ID == id {
			return true
		}
	}
	return false
}

func (s *Service) aggregateItemLocked(item *QueueItem, now time.Time) {
	if len(item.Sources) == 0 {
		return
	}
	bestIndex := 0
	bestScore := ScoreSource(item.Sources[0], now).Score
	for index := 1; index < len(item.Sources); index++ {
		score := ScoreSource(item.Sources[index], now).Score
		current := item.Sources[index]
		best := item.Sources[bestIndex]
		if score > bestScore ||
			(score == bestScore && current.VisitOrder < best.VisitOrder) ||
			(score == bestScore && current.VisitOrder == best.VisitOrder && current.ID < best.ID) {
			bestIndex = index
			bestScore = score
		}
	}
	bestSource := item.Sources[bestIndex]
	item.BestSourceID = bestSource.ID
	item.Score = ScoreSource(bestSource, now)
	item.Text = bestSource.Text
	item.NormalizedText = bestSource.NormalizedText
	item.ContentHash = bestSource.ContentHash
	item.SourceCount = len(item.Sources)
	item.UpdatedAt = now

	driftConflicts := make([]Conflict, 0)
	for _, conflict := range item.Conflicts {
		if conflict.Type == ConflictContentDrift {
			driftConflicts = append(driftConflicts, conflict)
		}
	}
	generated := buildSourceConflicts(item, now)
	conflicts := make([]Conflict, 0, len(generated)+len(driftConflicts))
	conflicts = append(conflicts, generated...)
	conflicts = append(conflicts, driftConflicts...)
	item.Conflicts = conflicts
	sort.SliceStable(item.Conflicts, func(i, j int) bool {
		if item.Conflicts[i].ID == item.Conflicts[j].ID {
			return false
		}
		return item.Conflicts[i].ID < item.Conflicts[j].ID
	})
}

func buildSourceConflicts(item *QueueItem, now time.Time) []Conflict {
	if len(item.Sources) < 2 {
		return nil
	}
	out := []Conflict{{
		ID:         "conf-dup-" + item.ID,
		Type:       ConflictDuplicateSource,
		Message:    fmt.Sprintf("同一文本有 %d 个来源；队列保留最高优先级来源 %s，同时保留全部来源与差异信息", len(item.Sources), item.BestSourceID),
		Values:     sourcePriorityValues(item),
		Resolution: "highest_priority",
		DetectedAt: now,
	}}
	addFieldConflict := func(field, label string, value func(Source) string) {
		seen := make(map[string]bool)
		var values []ConflictValue
		for _, source := range item.Sources {
			valueText := value(source)
			if !seen[valueText] {
				seen[valueText] = true
				values = append(values, ConflictValue{SourceID: source.ID, Value: valueText})
			}
		}
		if len(seen) > 1 {
			out = append(out, Conflict{
				ID:         "conf-meta-" + item.ID + "-" + field,
				Type:       ConflictMetadataMismatch,
				Field:      field,
				Message:    fmt.Sprintf("多个来源的%s不一致，已分别保留", label),
				Values:     values,
				DetectedAt: now,
			})
		}
	}
	addFieldConflict("visitOrder", "页面访问顺序", func(source Source) string { return strconv.Itoa(source.VisitOrder) })
	addFieldConflict("visibleRatio", "可见区域比例", func(source Source) string { return fmt.Sprintf("%.2f", source.VisibleRatio) })
	addFieldConflict("importance", "内容重要度", func(source Source) string { return strconv.Itoa(source.Importance) })
	addFieldConflict("deadline", "到期时间", func(source Source) string {
		if source.Deadline == nil {
			return "none"
		}
		return source.Deadline.UTC().Format(time.RFC3339)
	})
	addFieldConflict("contentHash", "内容指纹", func(source Source) string { return source.ContentHash })
	return out
}

func sourcePriorityValues(item *QueueItem) []ConflictValue {
	values := make([]ConflictValue, 0, len(item.Sources))
	for _, source := range item.Sources {
		score := ScoreSource(source, item.UpdatedAt).Score
		values = append(values, ConflictValue{
			SourceID: source.ID,
			Value:    fmt.Sprintf("score=%.2f hash=%s", score, source.ContentHash),
		})
	}
	return values
}

type stateHashPayload struct {
	StateVersion int64            `json:"stateVersion"`
	Items        []stateItemHash  `json:"items"`
	Drafts       []stateDraftHash `json:"drafts"`
	PageRevision int              `json:"pageRevision"`
}

type stateItemHash struct {
	ID            string     `json:"id"`
	TextKey       string     `json:"textKey"`
	BestSourceID  string     `json:"bestSourceId"`
	Score         float64    `json:"score"`
	Locked        bool       `json:"locked"`
	LockSequence  int        `json:"lockSequence"`
	DeferredUntil *time.Time `json:"deferredUntil,omitempty"`
	ItemVersion   int        `json:"itemVersion"`
	SourceHashes  []string   `json:"sourceHashes"`
	ConflictIDs   []string   `json:"conflictIds"`
}

type stateDraftHash struct {
	ID        string `json:"id"`
	TaskID    string `json:"taskId"`
	ItemID    string `json:"itemId"`
	Text      string `json:"text"`
	Version   int    `json:"version"`
	UpdatedAt string `json:"updatedAt"`
}

func (s *Service) stateHashLocked() string {
	payload := stateHashPayload{StateVersion: s.stateVersion, PageRevision: s.pageRevision}
	for _, item := range s.items {
		h := stateItemHash{
			ID: item.ID, TextKey: item.TextKey, BestSourceID: item.BestSourceID,
			Score: item.Score.Score, Locked: item.Locked, LockSequence: item.LockSequence,
			DeferredUntil: item.DeferredUntil, ItemVersion: item.ItemVersion,
		}
		for _, source := range item.Sources {
			h.SourceHashes = append(h.SourceHashes, source.ID+":"+source.ContentHash)
		}
		for _, conflict := range item.Conflicts {
			h.ConflictIDs = append(h.ConflictIDs, conflict.ID)
		}
		payload.Items = append(payload.Items, h)
	}
	sort.Slice(payload.Items, func(i, j int) bool { return payload.Items[i].ID < payload.Items[j].ID })
	for _, draft := range s.drafts {
		payload.Drafts = append(payload.Drafts, stateDraftHash{
			ID: draft.ID, TaskID: draft.TaskID, ItemID: draft.ItemID, Text: draft.Text,
			Version: draft.Version, UpdatedAt: draft.UpdatedAt.UTC().Format(time.RFC3339Nano),
		})
	}
	sort.Slice(payload.Drafts, func(i, j int) bool { return payload.Drafts[i].TaskID < payload.Drafts[j].TaskID })
	data, _ := json.Marshal(payload)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])[:16]
}
