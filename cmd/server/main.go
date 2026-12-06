package main

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"repeating-group-studio/internal/api"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	distDir := os.Getenv("WEB_DIST")
	if distDir == "" {
		distDir = filepath.Join("web", "dist")
	}

	apiServer := api.NewServer(api.NewStub())
	root := http.NewServeMux()
	root.Handle("/api/", apiServer)
	root.HandleFunc("/", serveSPA(distDir))

	address := ":" + port
	log.Printf("repeating-group studio listening on http://localhost%s", address)
	if err := http.ListenAndServe(address, root); err != nil {
		log.Fatal(err)
	}
}

func serveSPA(distDir string) http.HandlerFunc {
	fileServer := http.FileServer(http.Dir(distDir))
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		cleanPath := filepath.Clean("/" + strings.TrimPrefix(r.URL.Path, "/"))
		target := filepath.Join(distDir, cleanPath)
		if info, err := os.Stat(target); err == nil && !info.IsDir() {
			fileServer.ServeHTTP(w, r)
			return
		}
		indexPath := filepath.Join(distDir, "index.html")
		if _, err := os.Stat(indexPath); err != nil {
			http.Error(w, "前端尚未构建，请先在 web 目录运行 npm run build", http.StatusServiceUnavailable)
			return
		}
		http.ServeFile(w, r, indexPath)
	}
}
