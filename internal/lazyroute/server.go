package lazyroute

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

const PageCodeVersion = "v3"
const MockName = "lazy-route-error-recovery-mock"

// Server bundles the Go mock server dependencies.
type Server struct {
	Ledger    *Ledger
	Tokens    *TokenGen
	WebDir    string
	LateDelay int
	Logger    *log.Logger
}

func New(webDir string, lateDelayMS int) *Server {
	return &Server{
		Ledger:    NewLedger(),
		Tokens:    NewTokenGen(),
		WebDir:    webDir,
		LateDelay: lateDelayMS,
		Logger:    log.New(os.Stdout, "[server] ", log.LstdFlags),
	}
}

// Handler builds the HTTP mux. All API responses are JSON; the web directory is
// served at root so the browser loads real ES modules from this Go process.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/ledger", s.handleLedger)
	mux.HandleFunc("POST /api/ledger/reset", s.handleLedgerReset)
	mux.HandleFunc("GET /api/plan", s.handlePlan)
	mux.HandleFunc("GET /api/content", s.handleContent)
	mux.HandleFunc("GET /api/article/{key}", s.handleArticle)
	mux.HandleFunc("/", s.handleStatic)
	return logRequests(mux, s.Logger)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"name":           MockName,
		"codeVersion":    PageCodeVersion,
		"pageCodeVersion": PageCodeVersion,
		"ledgerRecords":  len(s.Ledger.Snapshot()),
	})
}

func (s *Server) handleLedger(w http.ResponseWriter, r *http.Request) {
	records := s.Ledger.Snapshot()
	module := r.URL.Query().Get("module")
	script := r.URL.Query().Get("script")
	scenario := r.URL.Query().Get("scenario")
	filtered := make([]Record, 0, len(records))
	order := make([]map[string]any, 0, len(records))
	for _, rec := range records {
		if module != "" && rec.Module != module {
			continue
		}
		if script != "" && rec.Script != script {
			continue
		}
		if scenario != "" && rec.Scenario != scenario {
			continue
		}
		filtered = append(filtered, rec)
		order = append(order, map[string]any{
			"seq": rec.Seq, "module": rec.Module, "label": rec.Label, "status": rec.Status,
			"kind": rec.Kind, "phase": rec.Phase, "resultToken": rec.ResultToken,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"records": filtered, "order": order})
}

func (s *Server) handleLedgerReset(w http.ResponseWriter, r *http.Request) {
	s.Ledger.Reset()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	ext := strings.ToLower(filepath.Ext(r.URL.Path))
	switch ext {
	case ".js", ".mjs":
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	case ".css":
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case ".html":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	case ".json":
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
	}
	dir := s.WebDir
	if dir == "" {
		dir = "web"
	}
	http.FileServer(http.Dir(dir)).ServeHTTP(w, r)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeAPIError(w http.ResponseWriter, status int, code, message, phase, requestID string, extra map[string]any) {
	errBody := map[string]any{
		"code":       code,
		"message":    message,
		"httpStatus": status,
		"phase":      phase,
		"requestId":  requestID,
	}
	for k, v := range extra {
		errBody[k] = v
	}
	writeJSON(w, status, map[string]any{"error": errBody})
}

func logRequests(h http.Handler, logger *log.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			logger.Printf("%s %s%s", r.Method, r.URL.Path, r.URL.RawQuery)
		}
		h.ServeHTTP(w, r)
	})
}
