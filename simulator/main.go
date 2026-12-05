package main

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
)

func main() {
	store := NewStore()
	server := NewServer(store)

	// Serve the browser UI from ../web when running the simulator locally.
	webDir := filepath.Join("..", "web")
	if _, err := os.Stat(webDir); err == nil {
		server.mux.Handle("GET /", http.FileServer(http.Dir(webDir)))
	}

	addr := ":8080"
	if value := os.Getenv("SIMULATOR_ADDR"); value != "" {
		addr = value
	}
	log.Printf("offline manifest simulator listening on http://localhost%s", addr)
	log.Printf("UI: http://localhost%s/index.html", addr)
	if err := http.ListenAndServe(addr, server.mux); err != nil {
		log.Fatal(err)
	}
}
