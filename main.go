package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"
)

//go:embed all:web
var webFS embed.FS

func (h *Handler) staticHandler() http.Handler {
	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatalf("web embed failed: %v", err)
	}
	return http.FileServer(http.FS(sub))
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "18056"
	}
	addr := "127.0.0.1:" + port

	app := NewApp()
	handler := NewHandler(app).routes()

	log.Printf("表单批量填充预演台启动：http://%s/", addr)
	srv := &http.Server{Addr: addr, Handler: handler}
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
