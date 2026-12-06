package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"
	"time"
)

//go:embed all:web
var webEmbed embed.FS

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "18046"
	}
	initialScenario := os.Getenv("BATCH_TX_SCENARIO")
	if initialScenario == "" {
		initialScenario = "standard"
	}

	webSub, err := fs.Sub(webEmbed, "web")
	if err != nil {
		log.Fatalf("embed web fs: %v", err)
	}

	handler := NewHandler(webSub)
	// 启动时按环境变量选择初始场景（默认标准场景）。
	if _, ae := handler.svc.SwitchScenario(initialScenario); ae != nil {
		log.Printf("未知 BATCH_TX_SCENARIO=%q，回退 standard：%s", initialScenario, ae.Msg)
		_, _ = handler.svc.SwitchScenario("standard")
	}

	server := &http.Server{
		Addr:              "127.0.0.1:" + port,
		Handler:           handler.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	log.Printf("批量编辑事务控制后端已启动：http://127.0.0.1:%s/ （初始场景=%s，协议=%s）", port, initialScenario, Protocol)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server error: %v", err)
	}
}
