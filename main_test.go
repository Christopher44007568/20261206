package main

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEmbeddedWebWorkbench(t *testing.T) {
	webRoot, err := fs.Sub(webAssets, "web")
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	recorder := httptest.NewRecorder()
	http.FileServerFS(webRoot).ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("index status = %d", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "跨页面选择快照工作台") {
		t.Fatal("embedded index missing workbench title")
	}

	for _, path := range []string{"/css/styles.css", "/js/app.js", "/js/workbench.js", "/js/cross-page-ui.js", "/favicon.svg"} {
		request := httptest.NewRequest(http.MethodGet, path, nil)
		recorder := httptest.NewRecorder()
		http.FileServerFS(webRoot).ServeHTTP(recorder, request)
		if recorder.Code != http.StatusOK {
			t.Fatalf("%s status = %d", path, recorder.Code)
		}
	}
}
