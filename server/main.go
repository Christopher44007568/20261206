package server

import (
	"log"
	"net/http"
)

// Run 启动 mock API 与前端静态资源服务。
func Run(addr string) error {
	store := NewStore()
	mux := http.NewServeMux()
	store.RegisterRoutes(mux)
	mux.Handle("/", http.FileServer(http.Dir("web")))
	log.Printf("错误详情分组器 mock 服务已启动: http://localhost%s", addr)
	return http.ListenAndServe(addr, mux)
}
