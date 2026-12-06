package web

import "embed"

//go:embed index.html styles.css dom.js api.js render.js panels.js app.js events.js favicon.svg
var FS embed.FS
