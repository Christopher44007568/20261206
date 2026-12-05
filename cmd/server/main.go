package main

import (
	"io/fs"
	"log"
	"net/http"
	"os"

	"draftcompare/internal/domain"
	api "draftcompare/internal/httpapi"
	"draftcompare/web"
)

func main() {
	addr := os.Getenv("ADDR")
	if addr == "" {
		addr = ":8080"
	}

	currentID, drafts := domain.MockDrafts()
	store := domain.NewStore(currentID, drafts)
	stage := domain.NewBatchStage(domain.MockRecords())
	server := api.NewServer(store, stage)

	static, err := fs.Sub(web.Assets, "assets")
	if err != nil {
		log.Fatal(err)
	}
	fileServer := http.FileServer(http.FS(static))

	// The API mux owns /api/... directly; mounting it as the handler keeps
	// its full patterns (e.g. "GET /api/health") intact.
	mux := server.Mux()
	mux.HandleFunc("GET /api/{path...}", func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	})
	mux.Handle("GET /{path...}", spaHandler(static, fileServer))

	log.Printf("multi-version draft compare listening on %s", addr)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatal(err)
	}
}

// spaHandler serves embedded static files and falls back to index.html for
// client-side routes, while unknown /api paths still get a JSON 404.
func spaHandler(static fs.FS, fileServer http.Handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := trimSlash(r.URL.Path)
		if path == "" {
			path = "index.html"
		}
		if _, err := fs.Stat(static, path); err != nil {
			r2 := r.Clone(r.Context())
			r2.URL.Path = "/"
			fileServer.ServeHTTP(w, r2)
			return
		}
		fileServer.ServeHTTP(w, r)
	}
}

func trimSlash(path string) string {
	for len(path) > 0 && path[0] == '/' {
		path = path[1:]
	}
	return path
}
