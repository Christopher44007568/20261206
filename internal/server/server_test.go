package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"apsummary/internal/store"
)

func testServer(t *testing.T) (*Server, *httptest.Server, string) {
	t.Helper()
	diskStore, err := store.New(t.TempDir())
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	webFS := fstest.MapFS{
		"index.html": {Data: []byte("<!doctype html><html><title>可访问分页摘要器</title></html>")},
		"js/app.js":  {Data: []byte("export const app = true;\n")},
		"styles.css": {Data: []byte("body { color: #000; }\n")},
	}
	srv := New(diskStore, webFS)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts, diskStore.Dir()
}

func decodeBody(t *testing.T, resp *http.Response) map[string]any {
	t.Helper()
	defer resp.Body.Close()
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("响应不是合法 JSON: %v", err)
	}
	return body
}

func TestHealthAndDeterministicRecords(t *testing.T) {
	_, ts, _ := testServer(t)

	resp, err := http.Get(ts.URL + "/api/health")
	if err != nil {
		t.Fatalf("health 请求失败: %v", err)
	}
	health := decodeBody(t, resp)
	if resp.StatusCode != 200 || health["ok"] != true || health["recordCount"] != float64(153) {
		t.Fatalf("health 异常: status=%d body=%+v", resp.StatusCode, health)
	}

	url := ts.URL + "/api/records?page=1&pageSize=10"
	first, err := http.Get(url)
	if err != nil {
		t.Fatalf("records 请求失败: %v", err)
	}
	body := decodeBody(t, first)
	if first.StatusCode != 200 || body["ok"] != true {
		t.Fatalf("records 状态异常: %d %+v", first.StatusCode, body)
	}
	if body["total"] != float64(153) || body["totalPages"] != float64(16) || body["page"] != float64(1) {
		t.Fatalf("分页计数异常: %+v", body)
	}
	items, ok := body["items"].([]any)
	if !ok || len(items) != 10 {
		t.Fatalf("首页条目数异常: %T", body["items"])
	}
	firstRecord := items[0].(map[string]any)
	if firstRecord["id"] != "REC-0001" || firstRecord["title"] != "《边缘计算研究报告（第01期）》" {
		t.Fatalf("首条样例不可核对: %+v", firstRecord)
	}
	fingerprint := body["fingerprint"].(string)
	if len(fingerprint) != 64 {
		t.Fatalf("指纹长度异常: %d", len(fingerprint))
	}

	again, err := http.Get(url)
	if err != nil {
		t.Fatalf("重复请求失败: %v", err)
	}
	body2 := decodeBody(t, again)
	if body2["fingerprint"] != fingerprint {
		t.Fatalf("相同查询指纹不一致: %s vs %s", fingerprint, body2["fingerprint"])
	}
	items2 := body2["items"].([]any)
	if !reflectDeepEqual(items, items2) {
		t.Fatal("相同查询返回的条目不一致（混用了旧结果）")
	}
}

func TestRecordsFilterEmptyAndFault(t *testing.T) {
	_, ts, _ := testServer(t)

	resp, err := http.Get(ts.URL + "/api/records?q=%E5%8F%AF%E8%AE%BF%E9%97%AE%E6%80%A7")
	if err != nil {
		t.Fatalf("筛选请求失败: %v", err)
	}
	body := decodeBody(t, resp)
	if body["total"] != float64(8) {
		t.Fatalf("可访问性命中 = %v, 期望 8", body["total"])
	}

	emptyResp, err := http.Get(ts.URL + "/api/records?q=zzz-no-such-record")
	if err != nil {
		t.Fatalf("空筛选请求失败: %v", err)
	}
	emptyBody := decodeBody(t, emptyResp)
	if emptyBody["total"] != float64(0) {
		t.Fatalf("空结果 total = %v", emptyBody["total"])
	}
	emptyItems, ok := emptyBody["items"].([]any)
	if !ok || len(emptyItems) != 0 {
		t.Fatalf("空结果 items 应为空数组, got %T %v", emptyBody["items"], emptyBody["items"])
	}

	faultResp, err := http.Get(ts.URL + "/api/records?page=2&fault=page-error")
	if err != nil {
		t.Fatalf("故障请求本身失败: %v", err)
	}
	if faultResp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("故障应返回 500, got %d", faultResp.StatusCode)
	}
	faultBody := decodeBody(t, faultResp)
	if faultBody["ok"] != false {
		t.Fatalf("故障信封 ok 应为 false: %+v", faultBody)
	}
	errBody := faultBody["error"].(map[string]any)
	if errBody["code"] != "PAGE_FETCH_FAILED" {
		t.Fatalf("错误码 = %v, 期望 PAGE_FETCH_FAILED", errBody["code"])
	}

	failPageResp, err := http.Get(ts.URL + "/api/records?page=5&failPage=5")
	if err != nil {
		t.Fatalf("failPage 请求失败: %v", err)
	}
	if failPageResp.StatusCode != 500 {
		t.Fatalf("failPage=5 在第 5 页应 500, got %d", failPageResp.StatusCode)
	}
	otherPage, err := http.Get(ts.URL + "/api/records?page=4&failPage=5")
	if err != nil {
		t.Fatalf("非故障页请求失败: %v", err)
	}
	if otherPage.StatusCode != 200 {
		t.Fatalf("第 4 页不应触发 failPage 故障, got %d", otherPage.StatusCode)
	}
}

func TestWritebackPersistsToDiskBeforeReceipt(t *testing.T) {
	_, ts, dataDir := testServer(t)

	payload := []byte(`{"kind":"selection-snapshot","entryId":"main","selectedIds":["REC-0001","REC-0007"],"focus":{"id":"REC-0001","title":"《边缘计算研究报告（第01期）》"}}`)
	resp, err := http.Post(ts.URL+"/api/writeback", "application/json", bytes.NewReader(payload))
	if err != nil {
		t.Fatalf("写回请求失败: %v", err)
	}
	if resp.StatusCode != 200 {
		t.Fatalf("写回状态 = %d", resp.StatusCode)
	}
	body := decodeBody(t, resp)
	if body["ok"] != true || body["persisted"] != true || body["fsynced"] != true {
		t.Fatalf("写回回执未确认真实落盘: %+v", body)
	}
	if sha, _ := body["sha256"].(string); len(sha) != 64 {
		t.Fatalf("回执 sha256 异常: %q", body["sha256"])
	}
	onDisk, err := os.ReadFile(filepath.Join(dataDir, "writeback.json"))
	if err != nil {
		t.Fatalf("writeback.json 未真实落盘: %v", err)
	}
	if !strings.Contains(string(onDisk), "REC-0007") {
		t.Fatalf("落盘内容缺少写回快照: %s", onDisk)
	}

	getResp, err := http.Get(ts.URL + "/api/writeback")
	if err != nil {
		t.Fatalf("读取写回失败: %v", err)
	}
	getBody := decodeBody(t, getResp)
	if getResp.StatusCode != 200 || getBody["persisted"] != true {
		t.Fatalf("GET /api/writeback 异常: %d %+v", getResp.StatusCode, getBody)
	}

	badResp, err := http.Post(ts.URL+"/api/writeback", "application/json", strings.NewReader("{not json"))
	if err != nil {
		t.Fatalf("非法 JSON 请求失败: %v", err)
	}
	if badResp.StatusCode != 400 {
		t.Fatalf("非法 JSON 应 400, got %d", badResp.StatusCode)
	}

	faultResp, err := http.Post(ts.URL+"/api/writeback?fault=writeback-error", "application/json", bytes.NewReader(payload))
	if err != nil {
		t.Fatalf("故障写回请求失败: %v", err)
	}
	if faultResp.StatusCode != 500 {
		t.Fatalf("写回故障应 500, got %d", faultResp.StatusCode)
	}
}

func TestAuditEventsAreAppendedAndListed(t *testing.T) {
	_, ts, dataDir := testServer(t)

	auditPayload := `{"events":[
		{"type":"late-result-after-unmount","entryId":"entry-b","epoch":2,"params":{"page":1}},
		{"type":"summarizer-unmounted","entryId":"entry-b","epoch":2}
	]}`
	resp, err := http.Post(ts.URL+"/api/audit", "application/json", strings.NewReader(auditPayload))
	if err != nil {
		t.Fatalf("审计 POST 失败: %v", err)
	}
	body := decodeBody(t, resp)
	if resp.StatusCode != 200 || body["persisted"] != true || body["appended"] != float64(2) {
		t.Fatalf("审计写入回执异常: %d %+v", resp.StatusCode, body)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "audit.jsonl")); err != nil {
		t.Fatalf("audit.jsonl 未落盘: %v", err)
	}

	listResp, err := http.Get(ts.URL + "/api/audit")
	if err != nil {
		t.Fatalf("审计 GET 失败: %v", err)
	}
	listBody := decodeBody(t, listResp)
	if listBody["count"] != float64(2) {
		t.Fatalf("审计条数 = %v, 期望 2", listBody["count"])
	}
	events := listBody["events"].([]any)
	first := events[0].(map[string]any)
	if first["type"] != "late-result-after-unmount" || first["entryId"] != "entry-b" {
		t.Fatalf("首条审计内容异常: %+v", first)
	}
	if first["serverReceivedAtUnixMs"] == nil {
		t.Fatal("审计事件应带服务端接收时间戳")
	}
}

func TestStaticAssetsServedWithCorrectTypes(t *testing.T) {
	_, ts, _ := testServer(t)

	resp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatalf("首页请求失败: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("首页状态 = %d", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Fatalf("首页 Content-Type = %q", ct)
	}

	jsResp, err := http.Get(ts.URL + "/js/app.js")
	if err != nil {
		t.Fatalf("JS 请求失败: %v", err)
	}
	defer jsResp.Body.Close()
	if ct := jsResp.Header.Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Fatalf("JS Content-Type = %q", ct)
	}
}

func reflectDeepEqual(a, b any) bool {
	return jsonEqual(a, b)
}

func jsonEqual(a, b any) bool {
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	return bytes.Equal(ja, jb)
}
