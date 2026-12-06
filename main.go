package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"

	"uid5-0042/internal/snapshot"
)

//go:embed web
var webAssets embed.FS

func main() {
	store := snapshot.NewStore()
	if _, err := store.SeedDemo(); err != nil {
		log.Fatalf("seed demo failed: %v", err)
	}

	api := snapshot.NewServer(store).Handler()
	webRoot, err := fs.Sub(webAssets, "web")
	if err != nil {
		log.Fatalf("web assets: %v", err)
	}

	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.Handle("/", http.FileServerFS(webRoot))

	addr := os.Getenv("ADDR")
	if addr == "" {
		port := os.Getenv("PORT")
		if port == "" {
			port = "18042"
		}
		addr = "127.0.0.1:" + port
	}

	log.Printf("cross-page snapshot workbench listening on http://%s", addr)
	server := &http.Server{Addr: addr, Handler: mux}
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
