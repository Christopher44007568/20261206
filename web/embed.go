package web

import "embed"

// Files embeds the single-page frontend (index.html, app.js, style.css) so
// the built server works regardless of its working directory.
//
//go:embed index.html app.js style.css
var Files embed.FS
