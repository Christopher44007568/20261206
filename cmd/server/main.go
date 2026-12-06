// Command retry-console runs the Go interface simulator and serves the
// configurable frontend request-retry console.
package main

import (
	"flag"
	"io/fs"
	"log"
	"net/http"
	"os"
	"time"

	"retryconsole/internal/server"
	"retryconsole/web"
)

func main() {
	addr := flag.String("addr", envOr("ADDR", "127.0.0.1:18016"), "listen address")
	flag.Parse()

	webRoot, err := fs.Sub(web.Assets(), ".")
	if err != nil {
		log.Fatalf("embedded web assets unavailable: %v", err)
	}
	srv := server.New(webRoot)
	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	log.Printf("[retry-console] Go simulator listening on http://%s", *addr)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server error: %v", err)
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
