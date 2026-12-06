package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"localization-priority-queue/internal/copyqueue"
	"localization-priority-queue/internal/server"
	"localization-priority-queue/web"
)

func resolveAddr() string {
	if addr := strings.TrimSpace(os.Getenv("ADDR")); addr != "" {
		return addr
	}
	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "18021"
	}
	return "127.0.0.1:" + port
}

func main() {
	queueService := copyqueue.NewService()
	handler := server.New(queueService, web.FS).Handler()
	httpServer := &http.Server{
		Addr:              resolveAddr(),
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}

	go func() {
		log.Printf("翻译优先级排队器本地联调已启动：http://%s", httpServer.Addr)
		log.Printf("Go 接口桩版本契约：GET /api/stub/versions；当前响应版本 %s", copyqueue.ResponseVersionV2)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}()

	stopContext, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	<-stopContext.Done()

	shutdownContext, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(shutdownContext); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
}
