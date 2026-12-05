package main

import (
	"log"
	"net/http"
	"os"

	"reviewfilter/internal/review"
)

func main() {
	store := review.NewStore()
	review.Seed(store)

	mux := http.NewServeMux()
	mux.Handle("/api/", review.NewHandler(store))
	mux.Handle("/", http.FileServer(http.Dir("web")))

	addr := ":8080"
	if port := os.Getenv("PORT"); port != "" {
		addr = ":" + port
	}
	log.Printf("审阅筛选服务已启动: http://localhost%s  (API 版本 %s)", addr, "review-filter/1")
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatal(err)
	}
}
