package copyqueue

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

const (
	WeightVisit      = 0.26
	WeightVisibility = 0.20
	WeightImportance = 0.34
	WeightDeadline   = 0.20
)

func clamp01(value float64) float64 {
	if math.IsNaN(value) {
		return 0
	}
	return math.Max(0, math.Min(1, value))
}

// VisitScore converts a one-based page-access position into an earlier-is-higher
// signal. The decay keeps every observed visit order meaningful.
func VisitScore(visitOrder int) float64 {
	if visitOrder <= 1 {
		return 1
	}
	return math.Round((1/(1+float64(visitOrder-1)*0.22))*1000) / 1000
}

func ImportanceScore(importance int) float64 {
	return clamp01(float64(importance) / 100)
}

// DeadlineScore treats overdue and imminent deadlines as highest urgency.
func DeadlineScore(deadline *time.Time, now time.Time) float64 {
	if deadline == nil {
		return 0.35
	}
	days := deadline.Sub(now).Hours() / 24
	if days <= 0 {
		return 1
	}
	return math.Round(clamp01(1-days/14)*1000) / 1000
}

func ScoreSource(source Source, now time.Time) ScoreComponents {
	visit := VisitScore(source.VisitOrder)
	visibility := clamp01(source.VisibleRatio)
	importance := ImportanceScore(source.Importance)
	deadline := DeadlineScore(source.Deadline, now)
	weighted := WeightVisit*visit +
		WeightVisibility*visibility +
		WeightImportance*importance +
		WeightDeadline*deadline
	score := math.Round(weighted*10000) / 100
	return ScoreComponents{
		Visit:      math.Round(visit*1000) / 1000,
		Visibility: math.Round(visibility*1000) / 1000,
		Importance: math.Round(importance*1000) / 1000,
		Deadline:   deadline,
		Weighted:   math.Round(weighted*10000) / 10000,
		Score:      score,
	}
}

func scoreKey(score ScoreComponents) string {
	return fmt.Sprintf("%.2f|%.3f|%.3f|%.3f|%.3f", score.Score, score.Visit, score.Visibility, score.Importance, score.Deadline)
}

// compareQueueItems gives a stable total order. Locked items are a manual lane;
// deferred items are handled separately by SortQueues.
func compareQueueItems(a, b QueueItem) bool {
	if a.Locked != b.Locked {
		return a.Locked
	}
	if a.Locked && b.Locked && a.LockSequence != b.LockSequence {
		return a.LockSequence < b.LockSequence
	}
	if a.Score.Score != b.Score.Score {
		return a.Score.Score > b.Score.Score
	}
	if a.BestSourceID != b.BestSourceID {
		return a.BestSourceID < b.BestSourceID
	}
	return a.ID < b.ID
}

func SortActive(items []QueueItem) []QueueItem {
	out := append([]QueueItem(nil), items...)
	sort.SliceStable(out, func(i, j int) bool { return compareQueueItems(out[i], out[j]) })
	return out
}

func SortDeferred(items []QueueItem, now time.Time) []QueueItem {
	out := append([]QueueItem(nil), items...)
	sort.SliceStable(out, func(i, j int) bool {
		ai := out[i].DeferredUntil
		aj := out[j].DeferredUntil
		if ai == nil && aj == nil {
			return out[i].ID < out[j].ID
		}
		if ai == nil {
			return false
		}
		if aj == nil {
			return true
		}
		if ai.Equal(*aj) {
			return out[i].ID < out[j].ID
		}
		return ai.Before(*aj)
	})
	return out
}

func IsDeferredActive(item QueueItem, now time.Time) bool {
	return item.DeferredUntil != nil && item.DeferredUntil.After(now)
}

func ResultVersion(apiVersion string, stateVersion int64, payloadHash string) string {
	normalized := strings.ReplaceAll(payloadHash, "-", "")
	if len(normalized) > 12 {
		normalized = normalized[:12]
	}
	return fmt.Sprintf("RESULT-%s-%d-%s", strings.ToUpper(apiVersion), stateVersion, normalized)
}

func SummarizeConflicts(items []QueueItem) []Conflict {
	var out []Conflict
	for _, item := range items {
		out = append(out, item.Conflicts...)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].DetectedAt.Equal(out[j].DetectedAt) {
			return out[i].ID < out[j].ID
		}
		return out[i].DetectedAt.After(out[j].DetectedAt)
	})
	return out
}
