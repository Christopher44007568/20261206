package web

import "testing"

func TestEmbeddedAssetsArePresent(t *testing.T) {
	assets := []string{
		"index.html", "styles.css", "dom.js", "api.js",
		"render.js", "panels.js", "app.js", "events.js", "favicon.svg",
	}
	for _, asset := range assets {
		if _, err := FS.Open(asset); err != nil {
			t.Errorf("embedded asset %s: %v", asset, err)
		}
	}
}
