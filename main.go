package main

import (
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"os"
	"time"
)

//go:embed web/*
var webFiles embed.FS

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	sim := NewSimulator()
	api := NewAPI(sim)

	webRoot, err := fs.Sub(webFiles, "web")
	if err != nil {
		log.Fatal(err)
	}
	static := http.FileServer(http.FS(webRoot))

	mux := http.NewServeMux()
	mux.HandleFunc("/api/bootstrap", api.Bootstrap)
	mux.HandleFunc("/api/query", api.Query)
	mux.HandleFunc("/api/cancel", api.Cancel)
	mux.HandleFunc("/api/reasons", api.Reasons)
	mux.HandleFunc("/api/reasons/", api.ReasonAction)
	mux.HandleFunc("/api/events", api.Events)
	mux.HandleFunc("/api/reconcile", api.Reconcile)
	mux.HandleFunc("/api/version", api.Version)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"mode":    "local-delay-simulator",
			"version": sim.CurrentVersion(),
		})
	})
	mux.Handle("/", static)

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           withMiddleware(mux),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("causal panel listening on http://localhost:%s", port)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func withMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method == http.MethodOptions {
			w.Header().Set("Allow", "GET, POST, OPTIONS")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("encode response: %v", err)
	}
}
