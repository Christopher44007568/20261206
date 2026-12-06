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

	"apsummary/internal/server"
	"apsummary/internal/store"
)

//go:embed web
var webAssets embed.FS

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	port := envOr("PORT", "18059")
	addr := envOr("ADDR", ":"+port)
	dataDir := envOr("DATA_DIR", "data")

	disk, err := store.New(dataDir)
	if err != nil {
		log.Fatalf("初始化本地数据目录 %q 失败: %v", dataDir, err)
	}

	webFS, err := fs.Sub(webAssets, "web")
	if err != nil {
		log.Fatalf("加载嵌入的 web 资源失败: %v", err)
	}

	srv := server.New(disk, webFS)
	httpServer := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	listener, err := net.Listen("tcp", addr)
	explicitAddr := os.Getenv("ADDR") != "" || os.Getenv("PORT") != ""
	if err != nil && !explicitAddr {
		for candidate := 18060; candidate <= 18099; candidate++ {
			probe := fmt.Sprintf(":%d", candidate)
			listener, err = net.Listen("tcp", probe)
			if err == nil {
				addr = probe
				break
			}
		}
	}
	if err != nil {
		log.Fatalf("监听 %s 失败: %v", addr, err)
	}

	log.Printf("可访问分页结果摘要器已启动: http://localhost%s", addr)
	log.Printf("确定性样例接口: http://localhost%s/api/records?page=1&pageSize=10", addr)
	log.Printf("本地落盘目录: %s（写回与审计均 fsync 后才确认完成）", dataDir)
	if err := httpServer.Serve(listener); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
