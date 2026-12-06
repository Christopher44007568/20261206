package main

import (
	"context"
	"embed"
	"flag"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

//go:embed web
var webAssets embed.FS

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "local HTTP listen address")
	flag.Parse()

	store := NewStore()
	handler, err := newHTTPHandler(store)
	if err != nil {
		log.Fatal(err)
	}

	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	log.Printf("表单浏览服务已启动：http://%s", listener.Addr())
	go func() {
		if err := server.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Printf("HTTP 服务退出：%v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = server.Shutdown(ctx)
}

func newHTTPHandler(store *Store) (http.Handler, error) {
	webRoot, err := fs.Sub(webAssets, "web")
	if err != nil {
		return nil, err
	}
	api := &apiHandler{store: store, webRoot: webRoot}
	return api.routes(), nil
}

func normalizePath(path string) string {
	return strings.TrimSuffix(path, "/")
}
