package main

import (
	"io/fs"
	"testing"
)

func TestEmbeddedWebAssets(t *testing.T) {
	required := []string{
		"web/index.html",
		"web/styles.css",
		"web/js/app.js",
		"web/js/controller.js",
		"web/js/timeline.js",
		"web/js/view.js",
	}
	for _, path := range required {
		info, err := fs.Stat(webFS, path)
		if err != nil {
			t.Fatalf("embedded asset %s missing: %v", path, err)
		}
		if info.IsDir() || info.Size() == 0 {
			t.Fatalf("embedded asset %s is empty or directory", path)
		}
	}

	entries, err := fs.ReadDir(webFS, "web/js")
	if err != nil {
		t.Fatalf("read embedded web/js: %v", err)
	}
	if len(entries) < 6 {
		t.Fatalf("expected modular JS assets, got %d", len(entries))
	}
}
