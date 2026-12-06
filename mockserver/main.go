// Package main implements the local Go mock server that hosts the frontend
// memory leak detector demo and provides reproducible mock APIs.
package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"time"
)

type apiResponse struct {
	OK      bool        `json:"ok"`
	Service string      `json:"service"`
	Data    interface{} `json:"data"`
}

func writeJSON(w http.ResponseWriter, status int, payload interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, apiResponse{
		OK:      true,
		Service: "memory-leak-mock",
		Data: map[string]string{
			"status": "up",
			"time":   time.Now().UTC().Format(time.RFC3339),
		},
	})
}

func handleMockData(w http.ResponseWriter, _ *http.Request) {
	rows := make([]map[string]interface{}, 0, 25)
	for i := 0; i < 25; i++ {
		rows = append(rows, map[string]interface{}{
			"id":     i,
			"name":   "mock-row-" + string(rune('a'+i%26)),
			"weight": i * 7,
		})
	}
	writeJSON(w, http.StatusOK, apiResponse{
		OK:      true,
		Service: "memory-leak-mock",
		Data:    map[string]interface{}{"rows": rows},
	})
}

func handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	encoder := json.NewEncoder(w)
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	seq := 0
	for {
		select {
		case <-r.Context().Done():
			log.Printf("SSE client disconnected")
			return
		case now := <-ticker.C:
			seq++
			payload := map[string]interface{}{
				"seq": seq,
				"at":  now.UTC().Format(time.RFC3339),
			}
			if _, err := w.Write([]byte("event: metrics\n")); err != nil {
				return
			}
			if _, err := w.Write([]byte("data: ")); err != nil {
				return
			}
			if err := encoder.Encode(payload); err != nil {
				return
			}
			if _, err := w.Write([]byte("\n\n")); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func newMux(staticDir string) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", handleHealth)
	mux.HandleFunc("/api/mock-data", handleMockData)
	mux.HandleFunc("/api/events", handleEvents)
	mux.Handle("/", http.FileServer(http.Dir(staticDir)))
	return mux
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	staticDir := flag.String("static", "../web", "directory containing the demo site")
	flag.Parse()

	server := &http.Server{
		Addr:              *addr,
		Handler:           newMux(*staticDir),
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("memory leak mock server listening on http://%s (static: %s)", *addr, *staticDir)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
