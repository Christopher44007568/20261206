package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"time"

	"crossroute-batch-selection/internal/crossselect"
)

func main() {
	webDir := flag.String("web", envOr("WEB_DIR", "web"), "directory containing the static web app")
	flag.Parse()

	addr := os.Getenv("ADDR")
	if addr == "" {
		port := os.Getenv("PORT")
		if port == "" {
			port = "18035"
		}
		addr = "127.0.0.1:" + port
	}

	server := crossselect.NewServer(*webDir)
	httpServer := &http.Server{
		Addr:              addr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("跨路由批量选择保持 server listening on http://%s (web=%s)", addr, *webDir)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
