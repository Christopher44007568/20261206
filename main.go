package main

import (
	"embed"
	"flag"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"cacheatlas/internal/httpapi"
	"cacheatlas/internal/model"
)

//go:embed web
var webAssets embed.FS

//go:embed samples/catalog.json
var catalogJSON []byte

func main() {
	addr := flag.String("addr", envOr("ADDR", ":8080"), "HTTP listen address")
	flag.Parse()

	catalog, err := model.ParseCatalog(catalogJSON)
	if err != nil {
		log.Fatalf("load sample catalog: %v", err)
	}
	webFS, err := fs.Sub(webAssets, "web")
	if err != nil {
		log.Fatalf("open embedded web assets: %v", err)
	}

	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatalf("listen on %s: %v", *addr, err)
	}
	server := &http.Server{
		Handler:           httpapi.New(catalog, webFS).Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	host, port, splitErr := net.SplitHostPort(listener.Addr().String())
	if splitErr != nil || host == "::" || host == "0.0.0.0" {
		host = "localhost"
	}
	log.Printf("Cache Atlas listening on http://%s:%s", strings.Trim(host, "[]"), port)
	if err := server.Serve(listener); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
