package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"

	"github.com/userfeedback/uid5-0009/component-timeline/internal/stage"
)

//go:embed web
var webFS embed.FS

func main() {
	store := stage.NewStore()
	apiHandler := stage.NewHandler(store).Routes()

	webRoot, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatalf("load embedded web: %v", err)
	}

	mux := http.NewServeMux()
	mux.Handle("/api/", apiHandler)
	mux.Handle("/", http.FileServer(http.FS(webRoot)))

	addr := os.Getenv("ADDR")
	if addr == "" {
		port := os.Getenv("PORT")
		if port == "" {
			port = "18009"
		}
		addr = "127.0.0.1:" + port
	}

	log.Printf("组件状态时间线 listening on http://%s", addr)
	server := &http.Server{Addr: addr, Handler: mux}
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
