package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

// GroupView 是分组的展示视图：保留堆栈并聚合页面/组件/时间/操作上下文。
type GroupView struct {
	Group
	Count      int      `json:"count"`
	Pages      []string `json:"pages"`
	Components []string `json:"components"`
	BizIDs     []string `json:"bizIds"`
	Entries    []string `json:"entries"` // 形如 "global-handler ← /checkout"
	Actions    []string `json:"actions"`
	FirstSeen  string   `json:"firstSeen"`
	LastSeen   string   `json:"lastSeen"`
}

type stateResponse struct {
	Current    string         `json:"current"`
	Scenarios  []scenarioMeta `json:"scenarios"`
	Errors     []*ErrorRecord `json:"errors"`
	Pinned     []GroupView    `json:"pinned"`
	Unpinned   []GroupView    `json:"unpinned"`
	Batches    []*BatchResult `json:"batches"`
	Replays    []*ReplayRun   `json:"replays"`
	ServerTime time.Time      `json:"serverTime"`
}

type scenarioMeta struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

func (s *Store) buildGroupView(sc *Scenario, g *Group) GroupView {
	gv := GroupView{Group: *g, Count: len(g.ErrorIDs)}
	pageSet, compSet, bizSet := map[string]bool{}, map[string]bool{}, map[string]bool{}
	entrySet, actionSet := map[string]bool{}, map[string]bool{}
	var first, last time.Time
	for _, id := range g.ErrorIDs {
		e := sc.Errors[id]
		if e == nil {
			continue
		}
		pageSet[e.Page] = true
		compSet[e.Component] = true
		bizSet[e.BizID] = true
		// 共享上报入口时标注来源页面。
		entry := e.Entry
		if e.Source != "" && e.Source != e.Entry {
			entry = fmt.Sprintf("%s ← 来源 %s", e.Entry, e.Source)
		}
		entrySet[entry] = true
		for _, a := range e.Actions {
			actionSet[a] = true
		}
		if first.IsZero() || e.Timestamp.Before(first) {
			first = e.Timestamp
		}
		if e.Timestamp.After(last) {
			last = e.Timestamp
		}
	}
	gv.Pages, gv.Components, gv.BizIDs = keys(pageSet), keys(compSet), keys(bizSet)
	gv.Entries, gv.Actions = keys(entrySet), keys(actionSet)
	gv.FirstSeen, gv.LastSeen = fmtTime(first), fmtTime(last)
	return gv
}

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func fmtTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.Format("15:04:05")
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func decodeBody(r *http.Request, v any) error {
	defer r.Body.Close()
	return json.NewDecoder(r.Body).Decode(v)
}

func sortedErrors(sc *Scenario, bizID string) []*ErrorRecord {
	out := make([]*ErrorRecord, 0, len(sc.Errors))
	for _, e := range sc.Errors {
		if bizID != "" && !strings.EqualFold(e.BizID, bizID) {
			continue
		}
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Timestamp.Before(out[j].Timestamp) })
	return out
}
