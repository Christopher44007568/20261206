package main

import "embed"

//go:embed all:web
var webFS embed.FS

//go:embed all:components
var componentFS embed.FS
