package main

import (
	"bytes"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type testEnvelope struct {
	OK            bool            `json:"ok"`
	Code          string          `json:"code"`
	Message       string          `json:"message"`
	Protocol      string          `json:"protocol"`
	SchemaVersion string          `json:"schema_version"`
	TraceID       string          `json:"trace_id"`
	TaskID        string          `json:"task_id"`
	BatchID       string          `json:"batch_id"`
	Timestamp     string          `json:"timestamp"`
	Data          json.RawMessage `json:"data"`
}

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	sub, err := fs.Sub(webEmbed, "web")
	if err != nil {
		t.Fatalf("embed web: %v", err)
	}
	h := NewHandler(sub)
	srv := httptest.NewServer(h.Routes())
	t.Cleanup(srv.Close)
	return srv
}

func requestJSON(t *testing.T, method, url string, body any, headers map[string]string) (int, testEnvelope, string) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do request: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var env testEnvelope
	_ = json.Unmarshal(raw, &env)
	return resp.StatusCode, env, string(raw)
}

func decodeData[T any](t *testing.T, env testEnvelope) T {
	t.Helper()
	var out T
	if len(env.Data) > 0 {
		if err := json.Unmarshal(env.Data, &out); err != nil {
			t.Fatalf("decode data %s: %v", string(env.Data), err)
		}
	}
	return out
}

func TestHTTP_EnvelopeContractAndStatic(t *testing.T) {
	srv := newTestServer(t)
	status, env, _ := requestJSON(t, "GET", srv.URL+"/api/health", nil, nil)
	if status != 200 || !env.OK || env.Code != CodeOK {
		t.Fatalf("health 异常 status=%d env=%+v", status, env)
	}
	if env.Protocol != Protocol || env.SchemaVersion != SchemaVersion || env.TraceID == "" || env.Timestamp == "" {
		t.Fatalf("约定信封字段缺失: %+v", env)
	}
	health := decodeData[map[string]any](t, env)
	if health["service"] != "batch-edit-tx-backend" {
		t.Fatalf("health data 异常: %+v", health)
	}

	_, conv, _ := requestJSON(t, "GET", srv.URL+"/api/convention", nil, nil)
	cd := decodeData[map[string]any](t, conv)
	fields, _ := cd["envelope_fields"].([]any)
	if len(fields) < 10 {
		t.Fatalf("convention 应列出约定字段: %+v", cd["envelope_fields"])
	}

	_, sample, _ := requestJSON(t, "GET", srv.URL+"/api/sample/batch-flow", nil, nil)
	if sample.Code != CodeOK || sample.TaskID != "TASK-SAMPLE-20261206-0001" || sample.BatchID == "" {
		t.Fatalf("固定样例回包异常: %+v", sample)
	}

	resp, err := http.Get(srv.URL + "/")
	if err != nil {
		t.Fatalf("GET /: %v", err)
	}
	defer resp.Body.Close()
	html, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || !strings.Contains(string(html), "批量编辑") {
		t.Fatalf("静态首页未提供: status=%d len=%d", resp.StatusCode, len(html))
	}
}

func TestHTTP_NarrativeFlowAndIdempotency(t *testing.T) {
	srv := newTestServer(t)

	status, env, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks",
		CreateTaskRequest{Selection: []string{"CUST-1001", "CUST-1002", "CUST-1003", "CUST-1004", "CUST-1005", "CUST-1006"}}, nil)
	if status != 200 || env.TaskID == "" {
		t.Fatalf("create task: %d %+v", status, env)
	}
	created := decodeData[struct {
		Task BatchTask `json:"task"`
	}](t, env)
	taskID := created.Task.TaskID

	_, denv, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/drafts",
		DraftsRequest{View: ViewTable, Entries: draftEntries(demoMixedEdits())}, nil)
	if denv.Code != CodeOK {
		t.Fatalf("drafts: %+v", denv)
	}

	_, venv, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/validate", nil, nil)
	if venv.Code != CodeValidationFailed {
		t.Fatalf("部分失败校验应返回 code=%s，实际 %s", CodeValidationFailed, venv.Code)
	}
	vr := decodeData[ValidateResult](t, venv)
	if vr.Report.InvalidCount != 4 {
		t.Fatalf("期望 4 失败项，实际 %d", vr.Report.InvalidCount)
	}

	fixes := map[string]map[string]string{
		"CUST-1001": {"priority": "P0"},
		"CUST-1002": {"owner": "u-lina"},
		"CUST-1003": {"note": "修正后的备注"},
		"CUST-1005": {"status": "closed"},
	}
	_, fenvs, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/drafts",
		DraftsRequest{View: ViewFlow, Entries: draftEntries(fixes)}, nil)
	if fenvs.Code != CodeOK {
		t.Fatalf("fix drafts: %+v", fenvs)
	}
	_, venv2, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/validate", nil, nil)
	if venv2.Code != CodeOK {
		t.Fatalf("修正后校验应 OK，实际 %s msg=%s", venv2.Code, venv2.Message)
	}
	vr2 := decodeData[ValidateResult](t, venv2)
	if !vr2.Report.AllValid {
		t.Fatal("修正后应全部通过")
	}

	status, cenv, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/commit",
		map[string]string{}, map[string]string{"Idempotency-Key": "http-idem-001"})
	if status != 200 || cenv.Code != CodeOK || cenv.BatchID == "" {
		t.Fatalf("commit: status=%d env=%+v", status, cenv)
	}
	cr := decodeData[CommitResult](t, cenv)
	if cr.Batch.Count != 6 {
		t.Fatalf("批次条数异常 %d", cr.Batch.Count)
	}

	// 相同幂等键重放：同一批次，不产生第二批。
	_, cenv2, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/commit",
		map[string]string{}, map[string]string{"Idempotency-Key": "http-idem-001"})
	cr2 := decodeData[CommitResult](t, cenv2)
	if !cr2.IdempotentReplayed || cr2.Batch.BatchID != cr.Batch.BatchID {
		t.Fatalf("幂等重放异常: %+v", cr2)
	}
	// 不带键再次提交已完成事务：duplicate。
	_, cenv3, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/commit",
		map[string]string{"idem_key": "another-key"}, nil)
	cr3 := decodeData[CommitResult](t, cenv3)
	if !cr3.Duplicate || cr3.Batch.BatchID != cr.Batch.BatchID {
		t.Fatalf("重复提交应返回 duplicate: %+v", cr3)
	}

	_, henv, _ := requestJSON(t, "GET", srv.URL+"/api/batch/history", nil, nil)
	hist := decodeData[struct {
		Count   int           `json:"count"`
		Batches []BatchRecord `json:"batches"`
	}](t, henv)
	if hist.Count != 1 {
		t.Fatalf("历史批次应为 1，实际 %d", hist.Count)
	}
}

func TestHTTP_RollbackScenarioAndCancel(t *testing.T) {
	srv := newTestServer(t)

	if _, env, _ := requestJSON(t, "POST", srv.URL+"/api/scenario",
		ScenarioRequest{Scenario: "commit-rollback"}, nil); env.Code != CodeOK {
		t.Fatalf("switch scenario: %+v", env)
	}
	_, cenv, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks", map[string]any{}, nil)
	taskID := cenv.TaskID
	_, denv, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/drafts",
		DraftsRequest{Entries: draftEntries(demoValidEdits())}, nil)
	if denv.Code != CodeOK {
		t.Fatalf("drafts: %+v", denv)
	}
	if _, venv, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/validate", nil, nil); venv.Code != CodeOK {
		t.Fatalf("validate: %+v", venv)
	}
	status, renv, raw := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/commit",
		map[string]string{"idem_key": "rollback-1"}, nil)
	if status != 409 || renv.Code != CodeCommitRolledBack {
		t.Fatalf("回滚提交应 409 %s，实际 status=%d code=%s raw=%s", CodeCommitRolledBack, status, renv.Code, raw)
	}
	rd := decodeData[map[string]any](t, renv)
	if rd["rolled_back"] != true {
		t.Fatalf("回滚数据标记缺失: %+v", rd)
	}

	// 一次性故障已消耗，重试同一事务成功。
	status2, okEnv, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+taskID+"/commit",
		map[string]string{"idem_key": "rollback-2"}, nil)
	if status2 != 200 || okEnv.Code != CodeOK {
		t.Fatalf("回滚后重试应成功: status=%d env=%+v", status2, okEnv)
	}

	// 取消流程：新事务 -> 草稿 -> 取消 -> 恢复字段。
	_, cancelCreate, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks",
		CreateTaskRequest{Selection: []string{"CUST-1001"}}, nil)
	cancelID := cancelCreate.TaskID
	_, _, _ = requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+cancelID+"/drafts",
		DraftsRequest{Entries: []DraftEntry{{OwnerID: "CUST-1001", Changes: map[string]string{"priority": "P9"}}}}, nil)
	cstatus, cenv, _ := requestJSON(t, "POST", srv.URL+"/api/batch/tasks/"+cancelID+"/cancel", nil, nil)
	if cstatus != 200 || cenv.Code != CodeOK {
		t.Fatalf("cancel: %d %+v", cstatus, cenv)
	}
	cd := decodeData[map[string]any](t, cenv)
	if cd["cancelled"] != true {
		t.Fatalf("取消响应异常: %+v", cd)
	}
}

func TestHTTP_ErrorEnvelopes(t *testing.T) {
	srv := newTestServer(t)
	status, env, _ := requestJSON(t, "GET", srv.URL+"/api/batch/tasks/TASK-MISSING", nil, nil)
	if status != 404 || env.Code != CodeTaskNotFound || env.OK {
		t.Fatalf("未知任务应 404 错误信封: %d %+v", status, env)
	}
	status, env, _ = requestJSON(t, "POST", srv.URL+"/api/batch/import",
		LegacyExport{TaskNo: "OLD-1", SchemaVersion: "0.9.0"}, nil)
	if status != 400 || env.Code != CodeUnsupportedSchema {
		t.Fatalf("旧 schema 应 400: %d %+v", status, env)
	}
	status, env, _ = requestJSON(t, "POST", srv.URL+"/api/stage/sync-views",
		SyncViewsRequest{}, nil)
	if status != 400 || env.Code != CodeBadRequest {
		t.Fatalf("sync 缺 task_id 应 400: %d %+v", status, env)
	}
	status, env, _ = requestJSON(t, "POST", srv.URL+"/api/scenario",
		ScenarioRequest{Scenario: "nope"}, nil)
	if status != 404 || env.Code != CodeUnknownScenario {
		t.Fatalf("未知场景应 404: %d %+v", status, env)
	}
}
