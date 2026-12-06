// Command xfcd runs the cross-field contradiction detector server: a Go
// standard-library API plus an embedded native HTML/CSS/JS single page.
package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"xfcd/internal/httpserver"
	"xfcd/internal/model"
	"xfcd/internal/store"
	"xfcd/web"
)

func main() {
	defaultAddr := "127.0.0.1:18053"
	if port := strings.TrimSpace(os.Getenv("PORT")); port != "" {
		if strings.HasPrefix(port, ":") {
			defaultAddr = port
		} else {
			defaultAddr = "127.0.0.1:" + port
		}
	}
	addr := flag.String("addr", defaultAddr, "监听地址（也可用 PORT 环境变量）")
	flag.Parse()

	server := &http.Server{
		Addr:              *addr,
		Handler:           httpserver.New(store.New(), web.Files).Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	log.Printf("跨字段矛盾检测器启动：http://%s/ （嵌入式静态资源 web，引擎 %s）", *addr, model.EngineVersion)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("服务启动失败：%v", err)
	}
}
