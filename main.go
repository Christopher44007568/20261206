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

	"resource-fallback-orchestrator/internal/orchestrator"
	"resource-fallback-orchestrator/internal/server"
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

	srv := server.New(orchestrator.NewService(), webFS)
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

	log.Printf("前端资源失败降级编排器已启动: http://localhost%s", addr)
	log.Printf("Go 测试端点: GET  /api/degradation/catalog")
	log.Printf("Go 测试端点: POST /api/degradation/run （响应版本 %s）", orchestrator.ResponseVersion)
	log.Printf("任务台账:     GET  /api/degradation/runs （稳定顺序）")
	if err := httpServer.Serve(listener); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
