package server

import (
	"math"
	"time"

	"localization-priority-queue/internal/copyqueue"
)

type legacyQueueResponse struct {
	OK              bool              `json:"ok"`
	Feature         string            `json:"feature"`
	APIVersion      string            `json:"apiVersion"`
	ResponseVersion string            `json:"responseVersion"`
	ResultVersion   string            `json:"resultVersion"`
	GeneratedAt     time.Time         `json:"generatedAt"`
	StateVersion    int64             `json:"stateVersion"`
	Queue           []legacyQueueItem `json:"queue"`
}

type legacyQueueItem struct {
	Rank         int     `json:"rank"`
	ID           string  `json:"id"`
	TaskID       string  `json:"taskId"`
	Text         string  `json:"text"`
	Priority     int     `json:"priority"`
	Score        float64 `json:"score"`
	Locked       bool    `json:"locked"`
	Deferred     bool    `json:"deferred"`
	SourceCount  int     `json:"sourceCount"`
	BestSourceID string  `json:"bestSourceId"`
}

func toLegacyQueue(view copyqueue.QueueView) legacyQueueResponse {
	combined := append(append([]copyqueue.QueueItem{}, view.Active...), view.Deferred...)
	queue := make([]legacyQueueItem, 0, len(combined))
	for index, item := range combined {
		deferred := index >= len(view.Active)
		queue = append(queue, legacyQueueItem{
			Rank:         index + 1,
			ID:           item.ID,
			TaskID:       item.TaskID,
			Text:         item.Text,
			Priority:     int(math.Round(item.Score.Score)),
			Score:        item.Score.Score,
			Locked:       item.Locked,
			Deferred:     deferred,
			SourceCount:  item.SourceCount,
			BestSourceID: item.BestSourceID,
		})
	}
	return legacyQueueResponse{
		OK:              true,
		Feature:         view.Feature,
		APIVersion:      copyqueue.APIVersionV1,
		ResponseVersion: copyqueue.ResponseVersionV1,
		ResultVersion:   view.ResultVersion,
		GeneratedAt:     view.GeneratedAt,
		StateVersion:    view.StateVersion,
		Queue:           queue,
	}
}
