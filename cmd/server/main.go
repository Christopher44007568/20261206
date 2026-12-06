// Command server runs the Long Task Splitter Go response service: it serves
// the static web UI and the deterministic splitter API on 127.0.0.1:18013.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"longtasksplitter/internal/server"
	"longtasksplitter/internal/splitter"
)

func main() {
	addr := os.Getenv("ADDR")
	if addr == "" {
		port := os.Getenv("PORT")
		if port == "" {
			port = "18013"
		}
		addr = "127.0.0.1:" + port
	}
	webDir := os.Getenv("WEB_DIR")
	if webDir == "" {
		webDir = "web"
	}

	store := splitter.NewStore(nil)
	httpServer := &http.Server{
		Addr:              addr,
		Handler:           server.New(store, webDir).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("long-task-splitter response service listening on http://%s (web_dir=%s)", addr, webDir)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(ctx); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
}
