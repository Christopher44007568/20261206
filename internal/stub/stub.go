package stub

import (
	"fmt"
	"math"
	"sync"
	"time"

	"localization-priority-queue/internal/copyqueue"
)

const StubName = "translation-priority-queue-go-stub"

type VersionInfo struct {
	APIVersion      string `json:"apiVersion"`
	ResponseVersion string `json:"responseVersion"`
	ResultScheme    string `json:"resultScheme"`
	Current         bool   `json:"current"`
	LegacyShape     bool   `json:"legacyShape"`
	Description     string `json:"description"`
}

func VersionCatalog() []VersionInfo {
	return []VersionInfo{
		{
			APIVersion:      copyqueue.APIVersionV1,
			ResponseVersion: copyqueue.ResponseVersionV1,
			ResultScheme:    "RESULT-V1-<state>-<fingerprint>",
			Current:         false,
			LegacyShape:     true,
			Description:     "旧版扁平队列：只返回排名和整数优先级，不包含冲突、临时稿与历史。",
		},
		{
			APIVersion:      copyqueue.APIVersionV2,
			ResponseVersion: copyqueue.ResponseVersionV2,
			ResultScheme:    "RESULT-V2-<state>-<fingerprint>",
			Current:         true,
			LegacyShape:     false,
			Description:     "当前契约：聚合多来源、冲突信息、锁定/延后、临时稿、版本恢复和并发操作。",
		},
	}
}

type PlanSource struct {
	Text         string     `json:"text"`
	VisitOrder   int        `json:"visitOrder"`
	VisibleRatio float64    `json:"visibleRatio"`
	Importance   int        `json:"importance"`
	Deadline     *time.Time `json:"deadline"`
}

type PlanRequest struct {
	APIVersion string       `json:"apiVersion"`
	RequestID  string       `json:"requestId"`
	Now        *time.Time   `json:"now,omitempty"`
	Sources    []PlanSource `json:"sources"`
}

type PlanItem struct {
	SourceIndex int                        `json:"sourceIndex"`
	Text        string                     `json:"text"`
	Score       float64                    `json:"score"`
	Priority    int                        `json:"priority,omitempty"`
	Components  *copyqueue.ScoreComponents `json:"components,omitempty"`
}

type PlanResponse struct {
	StubName        string     `json:"stubName"`
	APIVersion      string     `json:"apiVersion"`
	ResponseVersion string     `json:"responseVersion"`
	ResultVersion   string     `json:"resultVersion"`
	RequestID       string     `json:"requestId"`
	GeneratedAt     time.Time  `json:"generatedAt"`
	SourceCount     int        `json:"sourceCount"`
	Results         []PlanItem `json:"results"`
}

type Stub struct {
	mu       sync.Mutex
	sequence int
	now      func() time.Time
}

func New() *Stub {
	return &Stub{now: time.Now}
}

func (st *Stub) Plan(request PlanRequest) PlanResponse {
	st.mu.Lock()
	st.sequence++
	sequence := st.sequence
	now := st.now()
	st.mu.Unlock()

	apiVersion := copyqueue.APIVersionV2
	if request.APIVersion == copyqueue.APIVersionV1 || request.APIVersion == "1" {
		apiVersion = copyqueue.APIVersionV1
	}
	if request.Now != nil {
		now = *request.Now
	}
	requestID := request.RequestID
	if requestID == "" {
		requestID = fmt.Sprintf("STUB-REQ-%06d", sequence)
	}

	results := make([]PlanItem, 0, len(request.Sources))
	fingerprint := ""
	for index, source := range request.Sources {
		domainSource := copyqueue.Source{
			Text:           source.Text,
			NormalizedText: copyqueue.NormalizeText(source.Text),
			VisitOrder:     source.VisitOrder,
			VisibleRatio:   source.VisibleRatio,
			Importance:     source.Importance,
			Deadline:       source.Deadline,
		}
		components := copyqueue.ScoreSource(domainSource, now)
		fingerprint += fmt.Sprintf("%d:%.2f|", index, components.Score)
		item := PlanItem{SourceIndex: index, Text: source.Text, Score: components.Score}
		if apiVersion == copyqueue.APIVersionV1 {
			item.Priority = int(math.Round(components.Score))
		} else {
			componentCopy := components
			item.Components = &componentCopy
		}
		results = append(results, item)
	}

	responseVersion := copyqueue.ResponseVersionV2
	if apiVersion == copyqueue.APIVersionV1 {
		responseVersion = copyqueue.ResponseVersionV1
	}
	return PlanResponse{
		StubName:        StubName,
		APIVersion:      apiVersion,
		ResponseVersion: responseVersion,
		ResultVersion:   copyqueue.ResultVersion(apiVersion, int64(sequence), copyqueue.ContentHash(fingerprint+"|"+requestID)),
		RequestID:       requestID,
		GeneratedAt:     now,
		SourceCount:     len(results),
		Results:         results,
	}
}
