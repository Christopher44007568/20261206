package web

import "embed"

// Assets holds the static single-page application so the server binary stays
// self-contained.
//
//go:embed all:assets
var Assets embed.FS
