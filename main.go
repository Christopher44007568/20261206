package main

import (
	"embed"
	"flag"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"multitabroute/internal/api"
	"multitabroute/internal/store"
)

//go:embed web/*
var webFiles embed.FS

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	dataDir := flag.String("data", "", "local data directory")
	flag.Parse()

	if *dataDir == "" {
		*dataDir = os.Getenv("MULTITAB_DATA_DIR")
	}
	if *dataDir == "" {
		*dataDir = ".data"
	}
	absData, err := filepath.Abs(*dataDir)
	if err != nil {
		log.Fatal(err)
	}
	db, err := store.New(absData)
	if err != nil {
		log.Fatalf("open local store: %v", err)
	}
	apiServer := &api.Server{Store: db}

	static, err := fs.Sub(webFiles, "web")
	if err != nil {
		log.Fatal(err)
	}
	fileServer := http.FileServer(http.FS(static))
	mux := http.NewServeMux()
	mux.Handle("/api/", apiServer.Routes())
	mux.Handle("/healthz", apiServer.Routes())
	mux.Handle("/health", apiServer.Routes())
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || !fileExists(static, r.URL.Path) {
			r.URL.Path = "/"
		}
		fileServer.ServeHTTP(w, r)
	})

	server := &http.Server{
		Addr:              *addr,
		Handler:           securityHeaders(mux),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
	}
	log.Printf("multi-tab route server listening on %s (data: %s)", *addr, absData)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func fileExists(fsys fs.FS, path string) bool {
	if path == "" || path == "/" {
		return true
	}
	f, err := fsys.Open(path[1:])
	if err != nil {
		return false
	}
	_ = f.Close()
	return true
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy",
			"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}
