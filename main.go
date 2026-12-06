package main

import (
	"flag"
	"log"
	"net/http"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8091", "监听地址")
	flag.Parse()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/data", handleData)
	mux.HandleFunc("POST /api/preview", handlePreview)
	mux.HandleFunc("POST /api/export", handleExport)
	mux.HandleFunc("POST /api/preview/batch", handleBatchPreview)
	mux.Handle("/", http.FileServer(http.Dir("static")))
	log.Printf("导出预览器本地服务: http://%s", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
