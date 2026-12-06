package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"ime-composition/internal/samples"
)

type apiError struct {
	Error string `json:"error"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func handleSample(w http.ResponseWriter, r *http.Request) {
	bizID := r.URL.Query().Get("bizId")
	if bizID == "" {
		bizID = samples.BizID
	}
	version := r.URL.Query().Get("version")
	sample, err := samples.Get(bizID, version)
	if err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, sample)
}

func handleVersions(w http.ResponseWriter, r *http.Request) {
	bizID := r.URL.Query().Get("bizId")
	if bizID == "" {
		bizID = samples.BizID
	}
	versions, err := samples.Versions(bizID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"bizId":    bizID,
		"versions": versions,
	})
}

func staticDir() string {
	if p := os.Getenv("WEB_DIR"); p != "" {
		return p
	}
	return filepath.Join("web")
}

func main() {
	addr := flag.String("addr", "127.0.0.1:18055", "HTTP 监听地址")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("/api/sample", handleSample)
	mux.HandleFunc("/api/versions", handleVersions)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	webRoot := staticDir()
	mux.Handle("/", http.FileServer(http.Dir(webRoot)))

	// 静态资源与 API 路由在日志里区分，便于联调排查。
	server := &http.Server{
		Addr:    *addr,
		Handler: loggingMux(mux),
	}
	log.Printf("输入法组合校验服务启动: http://%s  (bizId=%s)", *addr, samples.BizID)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("服务退出: %v", err)
	}
}

func loggingMux(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/healthz" {
			log.Printf("%s %s%s", r.Method, r.URL.Path, func() string {
				if r.URL.RawQuery != "" {
					return "?" + r.URL.RawQuery
				}
				return ""
			}())
		}
		next.ServeHTTP(w, r)
	})
}
