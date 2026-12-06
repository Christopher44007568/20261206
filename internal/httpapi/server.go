package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"strings"

	"cacheatlas/internal/model"
	"cacheatlas/internal/planner"
	"cacheatlas/internal/stub"
	"cacheatlas/internal/version"
)

type Server struct {
	catalog model.Catalog
	static  fs.FS
	locator *stub.LocalStub
}

type catalogResponse struct {
	model.Catalog
	DependencyEdges int `json:"dependencyEdges"`
}

type locatedSample struct {
	Module       string             `json:"module"`
	ModuleName   string             `json:"moduleName"`
	Version      string             `json:"version"`
	BusinessNo   string             `json:"businessNo"`
	Published    string             `json:"published"`
	Summary      string             `json:"summary"`
	Dependencies []model.Dependency `json:"dependencies"`
}

type comparisonResponse struct {
	Left     *locatedSample `json:"left,omitempty"`
	Right    *locatedSample `json:"right,omitempty"`
	Value    int            `json:"value"`
	Relation string         `json:"relation"`
}

type planRequest struct {
	Installed     map[string]string `json:"installed"`
	TargetModule  string            `json:"targetModule"`
	TargetVersion string            `json:"targetVersion"`
}

type validateRequest struct {
	Installed map[string]string `json:"installed"`
}

type validateResponse struct {
	Valid      bool                `json:"valid"`
	Violations []planner.Violation `json:"violations"`
}

func New(catalog model.Catalog, static fs.FS) *Server {
	return &Server{catalog: catalog, static: static, locator: stub.New(catalog)}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/catalog", s.handleCatalog)
	mux.HandleFunc("GET /api/stub/locate", s.handleLocate)
	mux.HandleFunc("GET /api/stub/samples/{businessNo}", s.handleLocate)
	mux.HandleFunc("GET /api/stub/compare", s.handleStubCompare)
	mux.HandleFunc("GET /api/version/compare", s.handleVersionCompare)
	mux.HandleFunc("POST /api/plan", s.handlePlan)
	mux.HandleFunc("POST /api/validate", s.handleValidate)
	mux.Handle("/", http.FileServer(http.FS(s.static)))
	return s.headers(mux)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"modules":  len(s.catalog.Modules),
		"baseline": s.catalog.Baseline,
	})
}

func (s *Server) handleCatalog(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, catalogResponse{
		Catalog:         s.catalog,
		DependencyEdges: s.catalog.DependencyEdgeCount(),
	})
}

func (s *Server) handleLocate(w http.ResponseWriter, r *http.Request) {
	businessNo := r.PathValue("businessNo")
	if businessNo == "" {
		businessNo = r.URL.Query().Get("businessNo")
	}
	ref, err := s.locator.LocateByBusinessNo(businessNo)
	if err != nil {
		writeError(w, http.StatusNotFound, err)
		return
	}
	writeJSON(w, http.StatusOK, compact(ref))
}

func (s *Server) handleStubCompare(w http.ResponseWriter, r *http.Request) {
	leftNo := r.URL.Query().Get("leftBusinessNo")
	rightNo := r.URL.Query().Get("rightBusinessNo")
	if leftNo == "" || rightNo == "" {
		writeError(w, http.StatusBadRequest, errors.New("leftBusinessNo and rightBusinessNo are required"))
		return
	}
	comparison, err := s.locator.CompareByBusinessNo(leftNo, rightNo)
	if err != nil {
		writeError(w, http.StatusNotFound, err)
		return
	}
	left := compact(comparison.Left)
	right := compact(comparison.Right)
	writeJSON(w, http.StatusOK, comparisonResponse{
		Left:     &left,
		Right:    &right,
		Value:    comparison.Value,
		Relation: comparison.Relation,
	})
}

func (s *Server) handleVersionCompare(w http.ResponseWriter, r *http.Request) {
	left := r.URL.Query().Get("left")
	right := r.URL.Query().Get("right")
	value, err := version.Compare(left, right)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, comparisonResponse{Value: value, Relation: relation(value)})
}

func (s *Server) handlePlan(w http.ResponseWriter, r *http.Request) {
	var req planRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req.TargetModule == "" || req.TargetVersion == "" {
		writeError(w, http.StatusBadRequest, errors.New("targetModule and targetVersion are required"))
		return
	}
	if req.Installed == nil {
		req.Installed = s.catalog.Baseline
	}
	plan, err := planner.ComputePlan(s.catalog, req.Installed, req.TargetModule, req.TargetVersion)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

func (s *Server) handleValidate(w http.ResponseWriter, r *http.Request) {
	var req validateRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req.Installed == nil {
		req.Installed = s.catalog.Baseline
	}
	violations := planner.ValidateInstalled(s.catalog, req.Installed)
	writeJSON(w, http.StatusOK, validateResponse{Valid: len(violations) == 0, Violations: violations})
}

func (s *Server) headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}

func compact(ref model.SampleRef) locatedSample {
	return locatedSample{
		Module:       ref.Module.ID,
		ModuleName:   ref.Module.Name,
		Version:      ref.Version.Version,
		BusinessNo:   ref.Version.BusinessNo,
		Published:    ref.Version.Published,
		Summary:      ref.Version.Summary,
		Dependencies: ref.Version.Dependencies,
	}
}

func decodeJSON(r *http.Request, target any) error {
	defer r.Body.Close()
	decoder := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("invalid JSON body: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

func relation(value int) string {
	switch {
	case value < 0:
		return "older"
	case value > 0:
		return "newer"
	default:
		return "equal"
	}
}
