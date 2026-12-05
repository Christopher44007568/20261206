package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func newTestServer() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/version", handleVersion)
	mux.HandleFunc("/api/records", handleRecords)
	return mux
}

func TestVersionIsMarkedInHeaderAndBody(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/version", nil)
	rec := httptest.NewRecorder()
	newTestServer().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("X-Api-Version"); got != APIVersion {
		t.Fatalf("X-Api-Version = %q, want %q", got, APIVersion)
	}
	var body versionResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body.APIVersion != APIVersion {
		t.Fatalf("body apiVersion = %q, want %q", body.APIVersion, APIVersion)
	}
}

func TestRecordsResponseHasNoSelectionField(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/records?page=1&pageSize=5", nil)
	rec := httptest.NewRecorder()
	newTestServer().ServeHTTP(rec, req)

	if rec.Header().Get("X-Api-Version") != APIVersion {
		t.Fatalf("records 响应必须标明版本")
	}
	// 原始字节层面确认接口不输出任何选择状态，页面选择只能由浏览器侧维护。
	raw := rec.Body.String()
	if contains(raw, "selected") || contains(raw, "selection") {
		t.Fatalf("响应不得携带选择字段: %s", raw)
	}

	var body recordsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if len(body.Items) != 5 {
		t.Fatalf("items len = %d, want 5", len(body.Items))
	}
	if body.Total != 40 || body.Page != 1 || body.PageSize != 5 {
		t.Fatalf("分页元数据错误: %+v", body)
	}
}

func TestPaginationIsStableAcrossRepeatedCalls(t *testing.T) {
	first := requestRecords(t, "/api/records?page=2&pageSize=10")
	second := requestRecords(t, "/api/records?page=2&pageSize=10")

	if len(first.Items) != 10 || len(second.Items) != 10 {
		t.Fatalf("两页都应返回 10 条")
	}
	for i := range first.Items {
		if first.Items[i].ID != second.Items[i].ID {
			t.Fatalf("重复请求分页结果不稳定: %q != %q", first.Items[i].ID, second.Items[i].ID)
		}
	}
	if first.Items[0].ID != "rec-11" {
		t.Fatalf("第二页首条应为 rec-11, got %q", first.Items[0].ID)
	}
	// 相邻页不得出现同一 id。
	pageOne := requestRecords(t, "/api/records?page=1&pageSize=10")
	pageOneIDs := map[string]bool{}
	for _, rec := range pageOne.Items {
		pageOneIDs[rec.ID] = true
	}
	for _, rec := range first.Items {
		if pageOneIDs[rec.ID] {
			t.Fatalf("记录 %q 同时出现在两页", rec.ID)
		}
	}
}

func TestFilterIsDeterministicAndCaseInsensitive(t *testing.T) {
	lower := requestRecords(t, "/api/records?q=beijing")
	upper := requestRecords(t, "/api/records?q=BEIJING")
	if lower.Total != upper.Total || lower.Total == 0 {
		t.Fatalf("大小写筛选结果应一致且非空: %d vs %d", lower.Total, upper.Total)
	}
	for i := range lower.Items {
		if lower.Items[i].ID != upper.Items[i].ID {
			t.Fatalf("筛选结果不确定: %q != %q", lower.Items[i].ID, upper.Items[i].ID)
		}
	}
	none := requestRecords(t, "/api/records?q=zzzz-no-match")
	if none.Total != 0 || len(none.Items) != 0 {
		t.Fatalf("无匹配时应为空页, total=%d", none.Total)
	}
}

func TestInvalidPageSizeFallsBack(t *testing.T) {
	body := requestRecords(t, "/api/records?pageSize=abc")
	if body.PageSize != 10 {
		t.Fatalf("非法 pageSize 应回退默认值, got %d", body.PageSize)
	}
}

func requestRecords(t *testing.T, target string) recordsResponse {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, target, nil)
	rec := httptest.NewRecorder()
	newTestServer().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s status = %d", target, rec.Code)
	}
	var body recordsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return body
}

func contains(s, sub string) bool {
	return len(sub) > 0 && indexOf(s, sub) >= 0
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
