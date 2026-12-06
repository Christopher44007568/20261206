package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"ime-composition/internal/samples"
)

func newTestMux() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/sample", handleSample)
	mux.HandleFunc("/api/versions", handleVersions)
	return mux
}

func TestSampleEndpointVersioning(t *testing.T) {
	srv := httptest.NewServer(newTestMux())
	defer srv.Close()

	res, err := http.Get(srv.URL + "/api/sample?bizId=" + samples.BizID + "&version=1.1.0")
	if err != nil {
		t.Fatalf("请求失败: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("状态码 = %d", res.StatusCode)
	}
	var got samples.Sample
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
		t.Fatalf("解码失败: %v", err)
	}
	if got.Version != "1.1.0" || got.RuleLang != "ja" {
		t.Fatalf("版本化样例不符: %+v", got)
	}
}

func TestSampleEndpointDefaultAndNotFound(t *testing.T) {
	srv := httptest.NewServer(newTestMux())
	defer srv.Close()

	res, err := http.Get(srv.URL + "/api/sample?bizId=" + samples.BizID)
	if err != nil {
		t.Fatalf("请求失败: %v", err)
	}
	var latest samples.Sample
	_ = json.NewDecoder(res.Body).Decode(&latest)
	res.Body.Close()
	if latest.Version != "2.0.0" {
		t.Fatalf("默认应返回最新版本, got %s", latest.Version)
	}

	missing, err := http.Get(srv.URL + "/api/sample?bizId=unknown")
	if err != nil {
		t.Fatalf("请求失败: %v", err)
	}
	defer missing.Body.Close()
	if missing.StatusCode != http.StatusNotFound {
		t.Fatalf("未知 bizId 应 404, got %d", missing.StatusCode)
	}
}

func TestVersionsEndpoint(t *testing.T) {
	srv := httptest.NewServer(newTestMux())
	defer srv.Close()

	res, err := http.Get(srv.URL + "/api/versions?bizId=" + samples.BizID)
	if err != nil {
		t.Fatalf("请求失败: %v", err)
	}
	defer res.Body.Close()
	var body struct {
		Versions []string `json:"versions"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatalf("解码失败: %v", err)
	}
	if len(body.Versions) != 3 || body.Versions[0] != "1.0.0" {
		t.Fatalf("版本列表不符: %v", body.Versions)
	}
}
