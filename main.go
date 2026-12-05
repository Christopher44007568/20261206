package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"time"
)

func main() {
	defaultAddr := "127.0.0.1:18024"
	if port := os.Getenv("PORT"); port != "" {
		defaultAddr = ":" + port
	}
	addr := flag.String("addr", defaultAddr, "HTTP listen address")
	flag.Parse()

	server, err := NewServer()
	if err != nil {
		log.Fatalf("initialize IME proxy: %v", err)
	}

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           server.Routes(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("IME composition editor and Go mock proxy listening on http://%s", *addr)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server error: %v", err)
	}
}
