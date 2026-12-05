// Package main implements the fixed-sample mock data service for the
// multi-version state aligner. It serves the canonical sample set
// (server/samples.json, embedded) over HTTP with explicit status fields:
// successful envelopes use "status":"ok", unknown resources return 404 with
// "status":"error" and an "error" message. The alignment logic itself lives
// in the shared, testable web/aligner.js module; this service only provides
// the fixed samples and clear service status.
package main

import (
	"embed"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"time"
)

const apiVersion = "v1"

//go:embed samples.json
var samplesFS embed.FS

// sampleFile is the on-disk canonical fixture document.
type sampleFile struct {
	Version         string            `json:"version"`
	Status          string            `json:"status"`
	Service         string            `json:"service"`
	RulebookVersion string            `json:"rulebookVersion"`
	Description     string            `json:"description"`
	Rulebook        []json.RawMessage `json:"rulebook"`
	Samples         []json.RawMessage `json:"samples"`
}

// sampleMeta is the small projection used by the list endpoint.
type sampleMeta struct {
	ID             string `json:"id"`
	Title          string `json:"title"`
	Description    string `json:"description"`
	Status         string `json:"status"`
	DivergenceDemo bool   `json:"divergenceDemo,omitempty"`
	EntityCounts   struct {
		Old int `json:"old"`
		New int `json:"new"`
	} `json:"entityCounts"`
}

type stateShape struct {
	Entities []json.RawMessage `json:"entities"`
}

type server struct {
	doc    sampleFile
	metas  map[string]sampleMeta
	webDir string
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-API-Version", apiVersion)
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeAPIError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{
		"version": apiVersion,
		"status":  "error",
		"error":   msg,
	})
}

func (s *server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"version":         apiVersion,
		"status":          "ok",
		"service":         s.doc.Service,
		"rulebookVersion": s.doc.RulebookVersion,
		"samples":         len(s.doc.Samples),
		"time":            time.Now().UTC().Format(time.RFC3339),
	})
}

func (s *server) handleSampleList(w http.ResponseWriter, _ *http.Request) {
	metas := make([]sampleMeta, 0, len(s.doc.Samples))
	for _, rawSample := range s.doc.Samples {
		var meta sampleMeta
		if err := json.Unmarshal(rawSample, &meta); err != nil {
			writeAPIError(w, http.StatusInternalServerError, "malformed sample: "+err.Error())
			return
		}
		var probe struct {
			OldState stateShape `json:"oldState"`
			NewState stateShape `json:"newState"`
		}
		_ = json.Unmarshal(rawSample, &probe)
		meta.EntityCounts.Old = len(probe.OldState.Entities)
		meta.EntityCounts.New = len(probe.NewState.Entities)
		metas = append(metas, meta)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"version": apiVersion,
		"status":  "ok",
		"count":   len(metas),
		"samples": metas,
	})
}

func (s *server) handleSampleDetail(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	meta, ok := s.metas[id]
	if !ok {
		writeAPIError(w, http.StatusNotFound, "sample not found: "+id)
		return
	}
	var rawSample json.RawMessage
	for _, raw := range s.doc.Samples {
		var probe struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(raw, &probe); err == nil && probe.ID == id {
			rawSample = raw
			break
		}
	}
	if rawSample == nil {
		writeAPIError(w, http.StatusNotFound, "sample not found: "+id)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"version":         apiVersion,
		"status":          "ok",
		"rulebookVersion": s.doc.RulebookVersion,
		"rulebook":        s.doc.Rulebook,
		"sample":          rawSample,
		"meta":            meta,
	})
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	code int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.code = code
	r.ResponseWriter.WriteHeader(code)
}

func withLogging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &statusRecorder{ResponseWriter: w, code: http.StatusOK}
		start := time.Now()
		next.ServeHTTP(rec, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.Path, rec.code, time.Since(start).Round(time.Millisecond))
	})
}

// buildMux wires API routes and optionally serves the static web/ directory.
func buildMux(data []byte, webDir string) (http.Handler, error) {
	doc := sampleFile{}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, err
	}
	s := &server{doc: doc, metas: map[string]sampleMeta{}, webDir: webDir}
	for _, rawSample := range doc.Samples {
		var meta sampleMeta
		if err := json.Unmarshal(rawSample, &meta); err != nil {
			return nil, err
		}
		var probe struct {
			OldState stateShape `json:"oldState"`
			NewState stateShape `json:"newState"`
		}
		if err := json.Unmarshal(rawSample, &probe); err == nil {
			meta.EntityCounts.Old = len(probe.OldState.Entities)
			meta.EntityCounts.New = len(probe.NewState.Entities)
		}
		s.metas[meta.ID] = meta
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/samples", s.handleSampleList)
	mux.HandleFunc("GET /api/samples/{id}", s.handleSampleDetail)

	if webDir != "" {
		if info, err := os.Stat(webDir); err == nil && info.IsDir() {
			fsys := http.FileServer(http.Dir(webDir))
			mux.Handle("GET /", fsys)
			log.Printf("serving static web dir: %s", webDir)
		} else {
			log.Printf("WEB_DIR %q not found; API only", webDir)
			mux.HandleFunc("GET /", func(w http.ResponseWriter, _ *http.Request) {
				writeJSON(w, http.StatusOK, map[string]any{
					"version":   apiVersion,
					"status":    "ok",
					"service":   s.doc.Service,
					"note":      "API-only mode; set WEB_DIR to the web/ directory to serve the UI",
					"endpoints": []string{"/api/health", "/api/samples", "/api/samples/{id}"},
				})
			})
		}
	} else {
		mux.HandleFunc("GET /", func(w http.ResponseWriter, _ *http.Request) {
			writeJSON(w, http.StatusOK, map[string]any{
				"version":   apiVersion,
				"status":    "ok",
				"service":   s.doc.Service,
				"endpoints": []string{"/api/health", "/api/samples", "/api/samples/{id}"},
			})
		})
	}

	return withLogging(withCORS(mux)), nil
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	addr := flag.String("addr", envOr("ADDR", "127.0.0.1:18461"), "listen address")
	webDir := flag.String("web", envOr("WEB_DIR", ""), "directory of static web assets")
	flag.Parse()

	raw, err := samplesFS.ReadFile("samples.json")
	if err != nil {
		log.Fatalf("read embedded samples: %v", err)
	}
	handler, err := buildMux(raw, *webDir)
	if err != nil {
		log.Fatalf("build router: %v", err)
	}
	log.Printf("state-aligner mock listening on http://%s (samples embedded)", *addr)
	srv := &http.Server{Addr: *addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server error: %v", err)
	}
}
