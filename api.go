package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

type API struct {
	sim *Simulator
}

func NewAPI(sim *Simulator) *API {
	return &API{sim: sim}
}

type BootstrapResponse struct {
	Mode            string               `json:"mode"`
	GeneratedAt     time.Time            `json:"generatedAt"`
	Version         int                  `json:"version"`
	Objects         []ObjectInfo         `json:"objects"`
	ConditionGroups []ConditionGroup     `json:"conditionGroups"`
	Defaults        Conditions           `json:"defaults"`
	Branches        []BranchInfo         `json:"branches"`
	Events          []RequestEvent       `json:"events"`
	Reasons         []CancellationReason `json:"reasons"`
	IdentityPolicy  string               `json:"identityPolicy"`
}

func (a *API) Bootstrap(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "GET required"})
		return
	}
	if !simulateSmallDelay(r.Context(), 220, 390) {
		return
	}
	s := a.sim
	s.mu.RLock()
	events := make([]RequestEvent, 0, len(s.events))
	for _, event := range s.events {
		events = append(events, event)
	}
	reasons := make([]CancellationReason, 0, len(s.reasons))
	for _, reason := range s.reasons {
		reasons = append(reasons, *reason)
	}
	version := s.version
	s.mu.RUnlock()
	sortEventsByStart(events)
	sortReasonsNewest(reasons)

	writeJSON(w, http.StatusOK, BootstrapResponse{
		Mode:            "local-delay-simulator",
		GeneratedAt:     time.Now(),
		Version:         version,
		Objects:         append([]ObjectInfo(nil), s.objects...),
		ConditionGroups: append([]ConditionGroup(nil), s.groups...),
		Defaults:        Conditions{Scope: "realtime", Window: "24h", Warehouse: "current"},
		Branches:        append([]BranchInfo(nil), s.branches...),
		Events:          events,
		Reasons:         reasons,
		IdentityPolicy:  "traceId + requestId + attemptId + branch",
	})
}

type QueryRequest struct {
	ObjectID      string        `json:"objectId"`
	ObjectName    string        `json:"objectName"`
	Conditions    Conditions    `json:"conditions"`
	Identity      Identity      `json:"identity"`
	Trigger       Trigger       `json:"trigger"`
	Generation    int           `json:"generation"`
	ClientVersion int           `json:"clientVersion"`
	Source        SourceContext `json:"source"`
}

type QueryResponse struct {
	Identity      Identity       `json:"identity"`
	Status        string         `json:"status"`
	Branch        BranchInfo     `json:"branch"`
	Version       int            `json:"version"`
	ServerVersion int            `json:"serverVersion"`
	TraceVersion  int            `json:"traceVersion"`
	StartedAt     time.Time      `json:"startedAt"`
	CompletedAt   time.Time      `json:"completedAt"`
	LatencyMs     int64          `json:"latencyMs"`
	Result        map[string]any `json:"result"`
	Acceptance    AcceptanceInfo `json:"acceptance"`
	Stale         bool           `json:"stale"`
}

func (a *API) Query(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	var req QueryRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid query payload"})
		return
	}
	if req.ObjectID == "" || req.Identity.TraceID == "" || req.Identity.RequestID == "" ||
		req.Identity.AttemptID == "" || req.Identity.Branch == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "identity and object are required"})
		return
	}
	branch, ok := a.sim.branchByKey(req.Identity.Branch)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown branch"})
		return
	}
	object, ok := a.sim.objectByID(req.ObjectID)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown object"})
		return
	}

	version := a.sim.beginTrace(req.Identity.TraceID)
	startedAt := time.Now()
	delay := a.sim.delayFor(branch, req.Generation)
	a.setActive(&ActiveRequest{
		Identity:  req.Identity,
		Status:    "running",
		Version:   version,
		StartedAt: startedAt,
	})

	if !waitForLocalDelay(r.Context(), delay) {
		a.sim.mu.Lock()
		if active, ok := a.sim.active[identityKey(req.Identity)]; ok {
			active.Status = "canceled"
			active.Reason = "客户端中止本地请求"
			ended := time.Now()
			active.EndedAt = &ended
		}
		a.sim.mu.Unlock()
		return
	}

	completedAt := time.Now()
	currentVersion := a.sim.CurrentVersion()
	accepted := version >= currentVersion
	reason := acceptanceReason(branch.Key, version, currentVersion)
	if !accepted {
		reason = fmt.Sprintf("版本 v%d 落后于当前 v%d，仅保留为历史证据", version, currentVersion)
	}
	result := buildQueryResult(branch.Key, object, req.Conditions, version, accepted)
	acceptance := AcceptanceInfo{
		Accepted:       accepted,
		Reason:         reason,
		Version:        version,
		ComparedTo:     currentVersion,
		AcceptanceType: acceptanceType(branch.Key, accepted),
		At:             completedAt,
	}
	status := "accepted"
	if !accepted {
		status = "stale"
	}
	a.completeActive(req.Identity, status, completedAt, accepted, reason)

	w.Header().Set("X-Simulated-Delay", delay.String())
	writeJSON(w, http.StatusOK, QueryResponse{
		Identity:      req.Identity,
		Status:        status,
		Branch:        branch,
		Version:       version,
		ServerVersion: currentVersion,
		TraceVersion:  version,
		StartedAt:     startedAt,
		CompletedAt:   completedAt,
		LatencyMs:     completedAt.Sub(startedAt).Milliseconds(),
		Result:        result,
		Acceptance:    acceptance,
		Stale:         !accepted,
	})
}

func acceptanceReason(branch string, version, current int) string {
	switch branch {
	case "snapshot":
		return fmt.Sprintf("主快照 v%d 与当前版本一致，可作为查询结果接受", version)
	case "cancel":
		return "取消证据已闭合；未处理项保留来源，不阻断主结果"
	case "lineage":
		return "并发关系已闭合，作为因果证据并入最终结果"
	case "acceptance":
		if version == current {
			return fmt.Sprintf("当前版本 v%d 未被更新覆盖，接受最终结果", version)
		}
	}
	return fmt.Sprintf("版本 v%d 校验通过，接受分支证据", version)
}

func acceptanceType(branch string, accepted bool) string {
	if !accepted {
		return "stale-evidence"
	}
	if branch == "acceptance" {
		return "final-result"
	}
	return "branch-evidence"
}

func buildQueryResult(branch string, object ObjectInfo, conditions Conditions, version int, accepted bool) map[string]any {
	h := fnvHash(object.ID + conditions.Scope + conditions.Window + conditions.Warehouse)
	switch branch {
	case "snapshot":
		return map[string]any{
			"rows":        82 + int(h%180),
			"snapshot":    fmt.Sprintf("s-%d", version),
			"fresh":       accepted,
			"object":      object.Name,
			"region":      object.Region,
			"warehouse":   conditions.Warehouse,
			"changedRows": 3 + int(h%7),
		}
	case "cancel":
		return map[string]any{
			"unresolved": 1 + int(h%3),
			"linked":     4 + int(h%6),
			"sourceKept": true,
		}
	case "lineage":
		return map[string]any{
			"concurrencyPeak": 4,
			"sharedKeys":      7 + int(h%11),
			"orphanBranches":  0,
			"edges":           9 + int(h%9),
		}
	case "acceptance":
		return map[string]any{
			"strategy": "latest-version-wins",
			"version":  version,
			"accepted": accepted,
			"guard":    "trace/request/attempt",
		}
	default:
		return map[string]any{"ok": accepted}
	}
}

func fnvHash(value string) uint32 {
	var hash uint32 = 2166136261
	for _, r := range value {
		hash ^= uint32(r)
		hash *= 16777619
	}
	return hash
}

func (a *API) setActive(active *ActiveRequest) {
	a.sim.mu.Lock()
	defer a.sim.mu.Unlock()
	a.sim.active[identityKey(active.Identity)] = active
}

func (a *API) completeActive(identity Identity, status string, ended time.Time, accepted bool, reason string) {
	a.sim.mu.Lock()
	defer a.sim.mu.Unlock()
	active, ok := a.sim.active[identityKey(identity)]
	if !ok {
		return
	}
	active.Status = status
	active.EndedAt = &ended
	active.Accepted = accepted
	active.Reason = reason
}

func sortEventsByStart(events []RequestEvent) {
	sort.Slice(events, func(i, j int) bool {
		return events[i].StartedAt.Before(events[j].StartedAt)
	})
}

func sortReasonsNewest(reasons []CancellationReason) {
	sort.Slice(reasons, func(i, j int) bool {
		return reasons[i].CreatedAt.After(reasons[j].CreatedAt)
	})
}

func actorInitial(name string) string {
	runes := []rune(strings.TrimSpace(name))
	if len(runes) == 0 {
		return "?"
	}
	return string(runes[0])
}

type CancelRequest struct {
	Identity    Identity      `json:"identity"`
	BranchLabel string        `json:"branchLabel"`
	Title       string        `json:"title"`
	Reason      string        `json:"reason"`
	Actor       string        `json:"actor"`
	ActorType   string        `json:"actorType"`
	Source      SourceContext `json:"source"`
	At          time.Time     `json:"at"`
}

func (a *API) Cancel(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	var req CancelRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid cancellation payload"})
		return
	}
	if req.Identity.TraceID == "" || req.Identity.RequestID == "" || req.Identity.AttemptID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "request identity is required"})
		return
	}
	if !simulateSmallDelay(r.Context(), 140, 320) {
		return
	}
	if req.At.IsZero() {
		req.At = time.Now()
	}
	if req.Actor == "" {
		req.Actor = "本地用户"
	}
	if req.ActorType == "" {
		req.ActorType = "user"
	}
	if req.BranchLabel == "" {
		req.BranchLabel = req.Identity.Branch
	}
	if req.Title == "" {
		req.Title = "请求分支被取消"
	}

	ticket := CancellationReason{
		ID:          fmt.Sprintf("crr_%d_%d", time.Now().UnixNano()%1_000_000, randInt(100, 999)),
		Identity:    req.Identity,
		Branch:      req.Identity.Branch,
		BranchLabel: req.BranchLabel,
		Title:       req.Title,
		Reason:      req.Reason,
		Actor:       req.Actor,
		ActorType:   req.ActorType,
		CreatedAt:   req.At,
		Status:      "unresolved",
		Source:      req.Source,
		TraceID:     req.Identity.TraceID,
	}
	a.sim.mu.Lock()
	a.sim.reasons[ticket.ID] = &ticket
	if active, ok := a.sim.active[identityKey(req.Identity)]; ok {
		active.Status = "canceled"
		active.Reason = req.Reason
		active.EndedAt = &req.At
	}
	a.sim.mu.Unlock()

	writeJSON(w, http.StatusCreated, map[string]any{
		"reason":         ticket,
		"unhandledCount": a.unresolvedCount(),
	})
}

func randInt(low, high int) int {
	return low + int(time.Now().UnixNano()%int64(high-low+1))
}

func (a *API) Reasons(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "GET required"})
		return
	}
	if !simulateSmallDelay(r.Context(), 160, 300) {
		return
	}
	status := r.URL.Query().Get("status")
	objectID := r.URL.Query().Get("objectId")
	all := a.allReasons()
	items := make([]CancellationReason, 0, len(all))
	for _, reason := range all {
		if status != "" && reason.Status != status {
			continue
		}
		if objectID != "" && reason.Source.ObjectID != objectID {
			continue
		}
		items = append(items, reason)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":          items,
		"unhandledCount": a.unresolvedCount(),
		"sourceScope":    "cross-query",
	})
}

func (a *API) allReasons() []CancellationReason {
	a.sim.mu.RLock()
	reasons := make([]CancellationReason, 0, len(a.sim.reasons))
	for _, reason := range a.sim.reasons {
		reasons = append(reasons, *reason)
	}
	a.sim.mu.RUnlock()
	sortReasonsNewest(reasons)
	return reasons
}

func (a *API) unresolvedCount() int {
	a.sim.mu.RLock()
	defer a.sim.mu.RUnlock()
	count := 0
	for _, reason := range a.sim.reasons {
		if reason.Status == "unresolved" {
			count++
		}
	}
	return count
}

func (a *API) ReasonAction(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/reasons/")
	id := strings.TrimSuffix(path, "/resolve")
	if id == "" || id == path {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "reason not found"})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	if !simulateSmallDelay(r.Context(), 90, 190) {
		return
	}
	a.sim.mu.Lock()
	reason, ok := a.sim.reasons[id]
	var copy CancellationReason
	if ok {
		reason.Status = "resolved"
		copy = *reason
	}
	a.sim.mu.Unlock()
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "reason not found"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"reason":         copy,
		"unhandledCount": a.unresolvedCount(),
	})
}

type EventRequest struct {
	Event RequestEvent `json:"event"`
}

func (a *API) Events(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		a.getEvents(w, r)
	case http.MethodPost:
		a.postEvent(w, r)
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "GET or POST required"})
	}
}

func (a *API) getEvents(w http.ResponseWriter, r *http.Request) {
	if !simulateSmallDelay(r.Context(), 120, 260) {
		return
	}
	traceID := r.URL.Query().Get("traceId")
	objectID := r.URL.Query().Get("objectId")
	a.sim.mu.RLock()
	events := make([]RequestEvent, 0, len(a.sim.events))
	for _, event := range a.sim.events {
		if traceID != "" && event.Identity.TraceID != traceID {
			continue
		}
		if objectID != "" && event.ObjectID != objectID {
			continue
		}
		events = append(events, event)
	}
	a.sim.mu.RUnlock()
	sortEventsByStart(events)
	writeJSON(w, http.StatusOK, map[string]any{
		"events": events,
		"count":  len(events),
	})
}

func (a *API) postEvent(w http.ResponseWriter, r *http.Request) {
	var req EventRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid event payload"})
		return
	}
	event := req.Event
	if event.ID == "" || event.Identity.TraceID == "" || event.Identity.RequestID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "event id and identity are required"})
		return
	}
	if !simulateSmallDelay(r.Context(), 70, 140) {
		return
	}
	if event.StartedAt.IsZero() {
		event.StartedAt = time.Now()
	}
	if event.Status == "" {
		event.Status = "accepted"
	}
	a.sim.mu.Lock()
	existing, found := a.sim.events[event.ID]
	if found {
		existing.Status = event.Status
		existing.EndedAt = event.EndedAt
		existing.ServerEnd = event.ServerEnd
		existing.Cancel = event.Cancel
		existing.Acceptance = event.Acceptance
		existing.Result = event.Result
		existing.HistoryOnly = event.HistoryOnly
		existing.LateReconcile = event.LateReconcile
		a.sim.events[event.ID] = existing
		event = existing
	} else {
		a.sim.events[event.ID] = event
	}
	a.sim.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"event":   event,
		"deduped": found,
		"policy":  "eventId is idempotent; request identities remain separate",
	})
}

type VersionResponse struct {
	State VersionState `json:"state"`
}

func (a *API) Version(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "GET required"})
		return
	}
	seen := 0
	if _, err := fmt.Sscanf(r.URL.Query().Get("seen"), "%d", &seen); err != nil {
		seen = a.sim.CurrentVersion()
	}
	if !simulateSmallDelay(r.Context(), 360, 680) {
		return
	}
	current, relation, message := a.sim.versionRelation(seen)
	writeJSON(w, http.StatusOK, VersionResponse{State: VersionState{
		ServerVersion: current,
		ClientVersion: seen,
		Relation:      relation,
		CheckedAt:     time.Now().Format(time.RFC3339Nano),
		Message:       message,
	}})
}

type ReconcileRequest struct {
	ClientVersion int        `json:"clientVersion"`
	InFlight      []Identity `json:"inFlight"`
}

func (a *API) Reconcile(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	var req ReconcileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid reconcile payload"})
		return
	}
	if !simulateSmallDelay(r.Context(), 760, 1180) {
		return
	}
	current, relation, _ := a.sim.versionRelation(req.ClientVersion)
	items := make([]ReconcileItem, 0, len(req.InFlight))
	a.sim.mu.RLock()
	for _, identity := range req.InFlight {
		item := ReconcileItem{Identity: identity, Version: current}
		if active, ok := a.sim.active[identityKey(identity)]; ok {
			item.Status = active.Status
			item.Version = active.Version
			item.Accepted = active.Accepted
			item.Reason = active.Reason
			if active.EndedAt != nil {
				item.EndedAt = active.EndedAt.Format(time.RFC3339Nano)
			}
			if active.Status == "running" && active.Reason == "" {
				item.Reason = "恢复校验：服务端仍在处理，保留在途状态"
			}
		} else if event, ok := a.eventByIdentity(identity); ok {
			item.Status = event.Status
			item.Version = event.Version
			item.LateWrite = event.LateReconcile
			if event.EndedAt != nil {
				item.EndedAt = event.EndedAt.Format(time.RFC3339Nano)
			}
			if event.Acceptance != nil {
				item.Accepted = event.Acceptance.Accepted
				item.Reason = event.Acceptance.Reason
			}
		} else {
			item.Status = "unknown"
			item.Reason = "服务端无此身份记录；保留本地证据等待完成"
		}
		items = append(items, item)
	}
	duplicates := a.duplicateRequestIDs()
	a.sim.mu.RUnlock()

	summary := fmt.Sprintf("已核对 %d 个在途身份；版本 v%d → v%d", len(items), req.ClientVersion, current)
	if len(items) == 0 {
		summary = "无在途请求；历史证据保持只读"
	}
	if len(duplicates) > 0 {
		summary += fmt.Sprintf("；%d 组重复 requestId 已按身份键分离", len(duplicates))
	}
	writeJSON(w, http.StatusOK, ReconcileResponse{
		CheckedAt:           time.Now().Format(time.RFC3339Nano),
		ServerVersion:       current,
		ClientVersion:       req.ClientVersion,
		Relation:            relation,
		Items:               items,
		DuplicateRequestIDs: duplicates,
		IdentityPolicy:      "trace + request + attempt + branch",
		Summary:             summary,
	})
}

func (a *API) eventByIdentity(identity Identity) (RequestEvent, bool) {
	key := identityKey(identity)
	for _, event := range a.sim.events {
		if identityKey(event.Identity) == key {
			return event, true
		}
	}
	return RequestEvent{}, false
}

func (a *API) duplicateRequestIDs() []string {
	seen := make(map[string]int)
	for _, event := range a.sim.events {
		seen[event.Identity.RequestID]++
	}
	ids := make([]string, 0)
	for id, count := range seen {
		if count > 1 {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}
