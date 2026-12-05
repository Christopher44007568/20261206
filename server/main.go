package main

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
)

func main() {
	store := NewStore()
	svc := NewService(store)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/items", handleItems(svc))
	mux.HandleFunc("POST /api/apply", handleApply(svc))
	mux.HandleFunc("GET /api/reconcile", handleReconcile(svc))
	mux.HandleFunc("POST /api/resolve", handleResolve(svc))
	mux.HandleFunc("POST /api/fault", handleFault(svc))

	// 前端静态资源默认位于可执行文件同级的 ../web，可用 WEB_DIR 覆盖。
	webDir := os.Getenv("WEB_DIR")
	if webDir == "" {
		exe, err := os.Executable()
		if err != nil {
			log.Fatal(err)
		}
		webDir = filepath.Join(filepath.Dir(exe), "..", "web")
	}
	mux.Handle("/", http.FileServer(http.Dir(webDir)))

	addr := ":8080"
	if port := os.Getenv("PORT"); port != "" {
		addr = ":" + port
	}
	log.Printf("optimistic update demo listening on http://localhost%s", addr)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatal(err)
	}
}
