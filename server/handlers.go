package server

import (
	"fmt"
	"net/http"
	"sort"
	"time"
)

// RegisterRoutes 注册全部 mock API 路由。
func (s *Store) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("POST /api/scenario", s.handleSwitchScenario)
	mux.HandleFunc("POST /api/groups/recompute", s.handleRecompute)
	mux.HandleFunc("POST /api/groups/pin", s.handlePin)
	mux.HandleFunc("POST /api/groups/clear", s.handleClear)
	mux.HandleFunc("GET /api/groups/summary", s.handleSummary)
	mux.HandleFunc("POST /api/reproduce", s.handleReproduce)
	mux.HandleFunc("POST /api/batch", s.handleBatch)
	mux.HandleFunc("POST /api/batch/retry", s.handleBatchRetry)
	mux.HandleFunc("POST /api/errors/ingest", s.handleIngest)
}

// handleIngest 模拟线上新异常上报：追加一条新的生产错误记录。
// 若其指纹命中已固定分组，重算后只会进入未固定队列。
func (s *Store) handleIngest(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := s.current()
	n := len(sc.Errors) + 1
	templates := []*ErrorRecord{}
	for _, e := range sc.Errors {
		templates = append(templates, e)
	}
	sort.Slice(templates, func(i, j int) bool { return templates[i].ID < templates[j].ID })
	tpl := templates[(n-1)%len(templates)]
	eid := fmt.Sprintf("%s-err-%03d", sc.ID, n)
	sc.Errors[eid] = &ErrorRecord{
		ID: eid, BizID: fmt.Sprintf("%s-NEW%03d", sc.ID, n),
		Message: tpl.Message, Stack: tpl.Stack, Fingerprint: tpl.Fingerprint,
		Page: tpl.Page, Component: tpl.Component, Entry: tpl.Entry, Source: tpl.Source,
		Actions:   tpl.Actions,
		Timestamp: time.Now(),
	}
	writeJSON(w, http.StatusOK, map[string]any{"ingested": eid, "total": len(sc.Errors)})
}

func (s *Store) handleState(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := s.current()
	bizID := r.URL.Query().Get("bizId")

	resp := stateResponse{Current: s.Current, ServerTime: time.Now()}
	for _, meta := range s.Scenarios {
		resp.Scenarios = append(resp.Scenarios, scenarioMeta{meta.ID, meta.Name, meta.Description})
	}
	sort.Slice(resp.Scenarios, func(i, j int) bool { return resp.Scenarios[i].ID < resp.Scenarios[j].ID })
	resp.Errors = sortedErrors(sc, bizID)

	groups := make([]*Group, 0, len(sc.Groups))
	for _, g := range sc.Groups {
		groups = append(groups, g)
	}
	sort.Slice(groups, func(i, j int) bool { return groups[i].ID < groups[j].ID })
	for _, g := range groups {
		gv := s.buildGroupView(sc, g)
		if g.Pinned {
			resp.Pinned = append(resp.Pinned, gv)
		} else {
			resp.Unpinned = append(resp.Unpinned, gv)
		}
	}
	for _, b := range sc.Batches {
		resp.Batches = append(resp.Batches, b)
	}
	sort.Slice(resp.Batches, func(i, j int) bool { return resp.Batches[i].CreatedAt.After(resp.Batches[j].CreatedAt) })
	resp.Replays = sc.Replays
	writeJSON(w, http.StatusOK, resp)
}

func (s *Store) handleSwitchScenario(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if err := decodeBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.Scenarios[req.ID]; !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "场景不存在"})
		return
	}
	s.Current = req.ID
	writeJSON(w, http.StatusOK, map[string]string{"current": s.Current})
}

func (s *Store) handleRecompute(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rep := s.current().recompute()
	writeJSON(w, http.StatusOK, rep)
}

func (s *Store) handlePin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		GroupID string `json:"groupId"`
		Pinned  bool   `json:"pinned"`
	}
	if err := decodeBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := s.current()
	g, ok := sc.Groups[req.GroupID]
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "分组不存在"})
		return
	}
	g.Pinned = req.Pinned
	g.UpdatedAt = time.Now()
	writeJSON(w, http.StatusOK, g)
}

func (s *Store) handleClear(w http.ResponseWriter, r *http.Request) {
	var req struct {
		GroupID string `json:"groupId"`
	}
	if err := decodeBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := s.current()
	if !sc.clearGroup(req.GroupID) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "分组不存在"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"cleared": req.GroupID, "errorsKept": len(sc.Errors),
		"note": "仅清理分组，原始错误记录保留",
	})
}
