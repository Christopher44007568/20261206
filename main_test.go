package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func post(t *testing.T, h http.HandlerFunc, body any) *httptest.ResponseRecorder {
	t.Helper()
	buf, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(buf))
	rec := httptest.NewRecorder()
	h(rec, req)
	return rec
}

func validConfig() Config {
	return Config{Format: "html", PageFrom: 1, PageTo: 2, TableTitle: "t", LinkMode: LinkPreserve}
}

func TestNormalizeRejectsBadInput(t *testing.T) {
	if _, err := (Config{Format: "exe", LinkMode: LinkPreserve}).normalize(); err == nil {
		t.Fatal("非法格式应被拒绝")
	}
	if _, err := (Config{Format: "html", LinkMode: "drop"}).normalize(); err == nil {
		t.Fatal("非法链接处理方式应被拒绝")
	}
}

func TestPreviewVersionStableAndPageScoped(t *testing.T) {
	rec1 := post(t, handlePreview, validConfig())
	rec2 := post(t, handlePreview, validConfig())
	var r1, r2 Rendered
	_ = json.NewDecoder(rec1.Body).Decode(&r1)
	_ = json.NewDecoder(rec2.Body).Decode(&r2)
	if r1.Version != r2.Version {
		t.Fatal("相同内容与配置必须得到相同版本")
	}
	cfg := validConfig()
	cfg.PageTo = 3
	rec3 := post(t, handlePreview, cfg)
	var r3 Rendered
	_ = json.NewDecoder(rec3.Body).Decode(&r3)
	if r3.Version == r1.Version {
		t.Fatal("页范围变化必须改变版本")
	}
}

func TestExportRejectsStaleVersion(t *testing.T) {
	rec := post(t, handleExport, map[string]any{
		"config": validConfig(), "version": "outdated",
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("版本不一致应返回 409，实际 %d", rec.Code)
	}
	prev := post(t, handlePreview, validConfig())
	var r Rendered
	_ = json.NewDecoder(prev.Body).Decode(&r)
	ok := post(t, handleExport, map[string]any{
		"config": validConfig(), "version": r.Version,
	})
	if ok.Code != http.StatusOK {
		t.Fatalf("版本一致应允许导出，实际 %d", ok.Code)
	}
	if got := ok.Header().Get("X-Content-Version"); got != r.Version {
		t.Fatalf("导出文件应携带与预览一致的版本，实际 %q", got)
	}
}

func TestBatchRejectsContradictoryInputs(t *testing.T) {
	items := []BatchItem{
		{ID: 1, Config: validConfig()},
		{ID: 1, Config: Config{Format: "csv", PageFrom: 1, PageTo: 2, TableTitle: "t", LinkMode: LinkFlatten}},
	}
	rec := post(t, handleBatchPreview, map[string]any{"items": items})
	if rec.Code != http.StatusConflict {
		t.Fatalf("矛盾输入必须返回 409 而非静默合并，实际 %d", rec.Code)
	}
	var body map[string]any
	_ = json.NewDecoder(rec.Body).Decode(&body)
	if len(body["conflicts"].([]any)) == 0 {
		t.Fatal("应列出具体冲突")
	}
}

func TestBatchAcceptsConsistentInputs(t *testing.T) {
	items := []BatchItem{
		{ID: 1, Config: validConfig()},
		{ID: 1, Config: validConfig()}, // 完全一致，去重而非冲突
		{ID: 2, Config: validConfig()},
	}
	rec := post(t, handleBatchPreview, map[string]any{"items": items})
	if rec.Code != http.StatusOK {
		t.Fatalf("一致输入应成功，实际 %d", rec.Code)
	}
}

func TestBoundaryDataPresent(t *testing.T) {
	rows := boundaryRows()
	if len(rows) != totalRows {
		t.Fatalf("期望 %d 行，实际 %d", totalRows, len(rows))
	}
	if rows[0].Title != "" || rows[0].Link != "" {
		t.Fatal("首条应为全空边界数据")
	}
	if !strings.Contains(rows[1].Title, "<script>") {
		t.Fatal("应包含 HTML 敏感字符样本")
	}
	rendered := render(Config{Format: "html", PageFrom: 1, PageTo: 1, LinkMode: LinkPreserve}, rows)
	joined := ""
	for _, s := range rendered.Sections {
		joined += s.Content
	}
	if strings.Contains(joined, "<script>alert") {
		t.Fatal("HTML 预览必须转义脚本内容")
	}
}

func TestLinkModes(t *testing.T) {
	rows := []Row{{ID: 1, Title: "a", Link: "https://x.y", Note: "n"}}
	flat := render(Config{Format: "html", PageFrom: 1, PageTo: 1, LinkMode: LinkFlatten}, rows)
	joined := ""
	for _, s := range flat.Sections {
		joined += s.Content
	}
	if strings.Contains(joined, "<a href") {
		t.Fatal("flatten 模式不应生成可点击链接")
	}
	kept := render(Config{Format: "html", PageFrom: 1, PageTo: 1, LinkMode: LinkPreserve}, rows)
	hasAnchor := false
	for _, s := range kept.Sections {
		if strings.Contains(s.Content, "<a href") {
			hasAnchor = true
		}
	}
	if !hasAnchor {
		t.Fatal("preserve 模式应生成可点击链接")
	}
	var notes []string
	got := linkText(LinkFootnote, "t", "https://x.y", &notes)
	if got != "t[1]" || len(notes) != 1 {
		t.Fatal("footnote 模式应生成编号引用")
	}
}
