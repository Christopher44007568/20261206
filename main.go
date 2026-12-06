package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"attachmentflow/internal/httpserver"
	"attachmentflow/internal/workflow"
	"attachmentflow/web"
)

func main() {
	address := flag.String("addr", "127.0.0.1:8090", "监听地址")
	flag.Parse()

	server := &http.Server{
		Addr:              *address,
		Handler:           httpserver.New(workflow.NewStore(), web.Files).Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	log.Printf("跨步骤附件依赖服务已启动: http://%s", *address)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
