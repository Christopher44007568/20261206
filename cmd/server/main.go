// Command server 启动字段依赖编排器的 Go 数据服务与 Web 演示界面。
package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"fieldorch/internal/orch"
	"fieldorch/internal/stage"
	"fieldorch/web"
)

type server struct {
	orch  *orch.Orchestrator
	stage *stage.Service
}

func main() {
	srv := &server{orch: orch.NewOrchestrator(), stage: stage.NewService()}
	handler := logging(srv.routes())

	addr := ":8080"
	if p := os.Getenv("PORT"); p != "" {
		addr = ":" + p
	}
	if len(os.Args) > 1 && os.Args[1] == "-addr" && len(os.Args) > 2 {
		addr = os.Args[2]
	}

	log.Printf("字段依赖编排器已启动: http://localhost%s （API 前缀 /api）", addr)
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}
	if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/schema", s.handleSchema)
	mux.HandleFunc("GET /api/graph", s.handleGraph)
	mux.HandleFunc("POST /api/schema/propose", s.handlePropose)
	mux.HandleFunc("POST /api/schema/confirm", s.handleConfirm)
	mux.HandleFunc("POST /api/schema/discard", s.handleDiscard)
	mux.HandleFunc("POST /api/evaluate", s.handleEvaluate)
	mux.HandleFunc("POST /api/draft", s.handleSetDraft)
	mux.HandleFunc("POST /api/answers/submit", s.handleSubmitAnswer)
	mux.HandleFunc("GET /api/answers", s.handleListAnswers)
	mux.HandleFunc("POST /api/reset", s.handleReset)
	mux.HandleFunc("POST /api/cond-field-stage/fetch", s.handleStageFetch)
	mux.HandleFunc("POST /api/stage/fetch", s.handleStageFetch)
	mux.HandleFunc("GET /api/cond-field-stage/race-trace", s.handleRaceTrace)
	mux.HandleFunc("GET /api/cond-field-stage/missing-demo", s.handleMissingDemo)
	mux.Handle("GET /", http.FileServerFS(web.FS))
	return mux
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.Path, sw.status, time.Since(start).Round(time.Millisecond))
	})
}
