package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"time"

	"batch-edit-confirmation-center/internal/batch"
	"batch-edit-confirmation-center/web"
)

func main() {
	defaultAddr := "127.0.0.1:18055"
	if envAddr := os.Getenv("ADDR"); envAddr != "" {
		defaultAddr = envAddr
	}
	addr := flag.String("addr", defaultAddr, "HTTP listen address")
	flag.Parse()

	store := batch.NewStore()
	server := batch.NewServer(store, web.Assets)
	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           server.Routes(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("批量编辑确认中心 mock API 启动: http://%s", *addr)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
