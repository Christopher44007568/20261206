package main

import (
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"time"

	"form-reset-undo-protection/internal/form"
	"form-reset-undo-protection/internal/rework"
	"form-reset-undo-protection/internal/server"
	"form-reset-undo-protection/internal/simulator"
)

//go:embed web
var webAssets embed.FS

func main() {
	addr := os.Getenv("ADDR")
	explicitAddr := addr != ""
	if addr == "" {
		port := os.Getenv("PORT")
		if port == "" {
			port = "8090"
		}
		addr = ":" + port
		explicitAddr = os.Getenv("PORT") != ""
	}

	webFS, err := fs.Sub(webAssets, "web")
	if err != nil {
		log.Fatalf("加载 web 资源失败: %v", err)
	}

	formSvc := form.NewService()
	reworkSvc := rework.NewService()
	simFactory := simulator.NewFactory()
	srv := server.New(formSvc, reworkSvc, simFactory, webFS)

	httpServer := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	listener, err := net.Listen("tcp", addr)
	if err != nil && !explicitAddr {
		for port := 8091; port <= 8120; port++ {
			candidate := fmt.Sprintf(":%d", port)
			listener, err = net.Listen("tcp", candidate)
			if err == nil {
				addr = candidate
				break
			}
		}
	}
	if err != nil {
		log.Fatalf("监听 %s 失败: %v", addr, err)
	}
	log.Printf("表单重置撤销保护已启动: http://localhost%s", addr)
	log.Printf("API 健康检查: http://localhost%s/api/health", addr)
	if err := httpServer.Serve(listener); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
