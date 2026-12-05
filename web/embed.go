package web

import "embed"

//go:embed index.html styles.css app.mjs render.mjs batch-model.mjs api-client.mjs batch-model.test.mjs
var Assets embed.FS
