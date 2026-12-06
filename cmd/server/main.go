package main

import (
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"

	"lazyroute/internal/lazyroute"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:18034", "listen address")
	web := flag.String("web", "", "directory containing the static web app (default: ./web next to the working directory)")
	lateDelay := flag.Int("late-delay", lazyroute.DefaultLateDelayMS, "scripted delay in milliseconds for late-result scenarios")
	flag.Parse()

	webDir := *web
	if webDir == "" {
		if _, err := os.Stat("web/index.html"); err == nil {
			webDir = "web"
		} else {
			exe, err := os.Executable()
			if err == nil {
				candidate := filepath.Join(filepath.Dir(exe), "..", "..", "web")
				if _, statErr := os.Stat(filepath.Join(candidate, "index.html")); statErr == nil {
					webDir = candidate
				}
			}
		}
	}

	server := lazyroute.New(webDir, *lateDelay)
	httpServer := &http.Server{Addr: *addr, Handler: server.Handler()}
	server.Logger.Printf("lazy-route mock server listening on %s (web=%s, lateDelay=%dms)", *addr, webDir, *lateDelay)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		fmt.Fprintln(os.Stderr, "server error:", err)
		os.Exit(1)
	}
}
