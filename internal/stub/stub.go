// Package stub is the Go interface stub for "route-level search state
// migration". It serves migrated search state and, on failure scenarios,
// returns candidate failure branches so a caller UI can switch scenarios and
// inspect every branch instead of clearing the entered query.
package stub

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"

	"searchroute/internal/migrate"
)

// Scenario selects a stub behavior. Scenarios are switchable through the
// X-Search-Scenario header or the ?scenario= query parameter.
type Scenario string

const (
	ScenarioOK                 Scenario = "ok"
	ScenarioTimeout            Scenario = "timeout"
	ScenarioUpstream502        Scenario = "upstream_502"
	ScenarioRateLimited        Scenario = "rate_limited"
	ScenarioMalformedJSON      Scenario = "malformed_json"
	ScenarioEmptyResult        Scenario = "empty_result"
	ScenarioLateResult         Scenario = "late_result"
	ScenarioBackgroundMutation Scenario = "background_mutation"
)

// BranchCandidate is one branch the client may follow when the stub reports a
// failure. The UI surfaces these instead of wiping the search box.
type BranchCandidate struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Retries     bool   `json:"retries"`
	KeepsInput  bool   `json:"keepsInput"`
	Description string `json:"description"`
}

// ScenarioInfo describes a scenario for the built-in console.
type ScenarioInfo struct {
	ID          Scenario `json:"id"`
	Label       string   `json:"label"`
	Failure     bool     `json:"failure"`
	Description string   `json:"description"`
}

var scenarios = map[Scenario]ScenarioInfo{
	ScenarioOK:                 {ScenarioOK, "成功响应", false, "迁移并返回搜索结果"},
	ScenarioTimeout:            {ScenarioTimeout, "上游超时", true, "模拟超时，给出重试/降级分支"},
	ScenarioUpstream502:        {ScenarioUpstream502, "上游 502", true, "网关错误，保留输入并列出候选分支"},
	ScenarioRateLimited:        {ScenarioRateLimited, "限流 429", true, "退避重试或缩小页大小"},
	ScenarioMalformedJSON:      {ScenarioMalformedJSON, "响应体损坏", true, "部分字段损坏时只丢弃无效部分"},
	ScenarioEmptyResult:        {ScenarioEmptyResult, "空结果", false, "零命中但状态完整保留"},
	ScenarioLateResult:         {ScenarioLateResult, "迟到结果", true, "结果到达时请求已被后续请求取代"},
	ScenarioBackgroundMutation: {ScenarioBackgroundMutation, "后台状态变化", true, "后台变化与路由状态存在依赖边界"},
}

func failureCandidates(s Scenario) []BranchCandidate {
	common := BranchCandidate{"retry", "重试当前路由", true, true, "以相同规范化参数重新发起请求"}
	switch s {
	case ScenarioTimeout:
		return []BranchCandidate{
			common,
			{"degrade_size", "缩小页大小重试", true, true, "size 50 -> 20，降低超时概率"},
			{"keep_input", "保留输入并暂停", false, true, "不清空查询，等待用户下一次操作"},
		}
	case ScenarioUpstream502:
		return []BranchCandidate{
			common,
			{"fallback_cache", "读取本地缓存", false, true, "展示上次成功结果并标注过期"},
			{"keep_input", "保留输入并暂停", false, true, "查询词与分面保留在路由中"},
		}
	case ScenarioRateLimited:
		return []BranchCandidate{
			{"backoff_retry", "退避后重试", true, true, "指数退避后重放规范化参数"},
			{"shrink_page", "减小页大小", true, true, "切换到 size=10 再请求"},
		}
	case ScenarioMalformedJSON:
		return []BranchCandidate{
			{"partial_accept", "只保留有效字段", false, true, "丢弃损坏字段，其余结果照常展示"},
			common,
		}
	case ScenarioLateResult:
		return []BranchCandidate{
			{"discard_stale", "丢弃迟到结果", false, true, "请求版本号落后，结果不写入界面"},
			{"inspect_boundary", "查看依赖边界", false, true, "定位迟到结果与当前路由状态的边界"},
		}
	case ScenarioBackgroundMutation:
		return []BranchCandidate{
			{"defer_background", "延迟应用后台变化", false, true, "后台变化入队，待当前请求结束再合并"},
			{"inspect_boundary", "查看依赖边界", false, true, "标注后台变化依赖的状态字段"},
		}
	default:
		return []BranchCandidate{common}
	}
}

type response struct {
	Scenario   Scenario            `json:"scenario"`
	OK         bool                `json:"ok"`
	Migrate    *migrate.Result     `json:"migrate,omitempty"`
	Results    []map[string]string `json:"results,omitempty"`
	Candidates []BranchCandidate   `json:"candidates,omitempty"`
	Error      *responseError      `json:"error,omitempty"`
}

type responseError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// ScenarioFromRequest reads the requested scenario from header then query.
func ScenarioFromRequest(r *http.Request) Scenario {
	if s := Scenario(r.Header.Get("X-Search-Scenario")); s != "" {
		if _, ok := scenarios[s]; ok {
			return s
		}
	}
	if s := Scenario(r.URL.Query().Get("scenario")); s != "" {
		if _, ok := scenarios[s]; ok {
			return s
		}
	}
	return ScenarioOK
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// HandleSearch powers POST /api/search and GET /api/search/state.
func HandleSearch(w http.ResponseWriter, r *http.Request) {
	sc := ScenarioFromRequest(r)
	mig := migrate.MigrateQuery(r.URL.RawQuery)

	switch sc {
	case ScenarioOK, ScenarioEmptyResult:
		resp := response{Scenario: sc, OK: true, Migrate: &mig}
		if sc == ScenarioOK {
			resp.Results = fakeResults(mig.State)
		}
		writeJSON(w, http.StatusOK, resp)
	case ScenarioMalformedJSON:
		resp := response{
			Scenario: sc, OK: true, Migrate: &mig,
			Results:    []map[string]string{{"id": "item-1", "title": mig.State.Keyword}},
			Candidates: failureCandidates(sc),
		}
		writeJSON(w, http.StatusOK, resp)
	case ScenarioRateLimited:
		writeJSON(w, http.StatusTooManyRequests, response{
			Scenario: sc, OK: false, Migrate: &mig,
			Candidates: failureCandidates(sc),
			Error:      &responseError{"rate_limited", "请求过于频繁，请退避后重试"},
		})
	default:
		status := http.StatusBadGateway
		code := string(sc)
		if sc == ScenarioTimeout {
			status = http.StatusGatewayTimeout
		}
		writeJSON(w, status, response{
			Scenario: sc, OK: false, Migrate: &mig,
			Candidates: failureCandidates(sc),
			Error:      &responseError{code, fmt.Sprintf("场景 %s 触发的失败分支", sc)},
		})
	}
}

// HandleScenarios lists every switchable scenario.
func HandleScenarios(w http.ResponseWriter, _ *http.Request) {
	list := make([]ScenarioInfo, 0, len(scenarios))
	for _, info := range scenarios {
		list = append(list, info)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })
	writeJSON(w, http.StatusOK, map[string]any{"scenarios": list})
}

func fakeResults(st migrate.State) []map[string]string {
	out := make([]map[string]string, 0, st.Size)
	for i := 0; i < st.Size; i++ {
		out = append(out, map[string]string{
			"id":    fmt.Sprintf("item-%d", (st.Page-1)*st.Size+i+1),
			"title": fmt.Sprintf("%s 结果 %d", st.Keyword, i+1),
		})
	}
	return out
}
