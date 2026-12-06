// Package web embeds the console static assets so the Go simulator can serve
// the complete frontend from a single binary.
package web

import "embed"

//go:embed index.html styles.css js
var assets embed.FS

// Assets is the embedded filesystem rooted at the web directory.
func Assets() embed.FS { return assets }
