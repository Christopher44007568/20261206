package main

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
)

type saveRequest struct {
	Device string       `json:"device"`
	Rev    int64        `json:"rev"`
	Layout DeviceLayout `json:"layout"`
}

func writeJSON(w http.ResponseWriter, status int, latencyMS int64, data interface{}, errMsg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-API-Version", apiVersion)
	w.Header().Set("X-Response-Ms", strconv.FormatInt(latencyMS, 10))
	w.WriteHeader(status)
	env := Envelope{
		Version:   apiVersion,
		OK:        status < 400,
		Error:     errMsg,
		LatencyMS: latencyMS,
		Data:      data,
	}
	_ = json.NewEncoder(w).Encode(env)
}

func queryMS(r *http.Request) int {
	ms, _ := strconv.Atoi(r.URL.Query().Get("delay"))
	return ms
}

func main() {
	st := newStore()
	catalog := seedFields()
	mux := newMux(st, catalog)
	addr := ":8080"
	if p := os.Getenv("PORT"); p != "" {
		addr = ":" + p
	}
	log.Printf("field order editor listening on http://localhost%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}

func newMux(st *store, catalog []FieldMeta) *http.ServeMux {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, delay(queryMS(r)), map[string]string{"status": "ok"}, "")
	})

	mux.HandleFunc("GET /api/fields", func(w http.ResponseWriter, r *http.Request) {
		ms := delay(queryMS(r))
		writeJSON(w, http.StatusOK, ms, map[string]interface{}{"fields": catalog}, "")
	})

	mux.HandleFunc("GET /api/layout", func(w http.ResponseWriter, r *http.Request) {
		ms := delay(queryMS(r))
		writeJSON(w, http.StatusOK, ms, st.snapshot(), "")
	})

	mux.HandleFunc("PUT /api/layout", func(w http.ResponseWriter, r *http.Request) {
		ms := delay(queryMS(r))
		var req saveRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, ms, nil, "invalid JSON body: "+err.Error())
			return
		}
		if !isDevice(req.Device) {
			writeJSON(w, http.StatusBadRequest, ms, nil, "unknown device: "+req.Device)
			return
		}
		if err := validateLayout(req.Layout, catalog); err != nil {
			writeJSON(w, http.StatusUnprocessableEntity, ms, nil, "invalid layout: "+err.Error())
			return
		}
		if req.Layout.Device != req.Device {
			writeJSON(w, http.StatusBadRequest, ms, nil, "layout.device does not match request device")
			return
		}
		// ?fail=1 simulates a server-side failure so the client must
		// roll back the visual order and restore keyboard focus.
		if r.URL.Query().Get("fail") == "1" {
			writeJSON(w, http.StatusInternalServerError, ms, nil, "simulated server failure: layout not persisted")
			return
		}
		current := st.snapshot()
		if req.Rev != current.Rev {
			writeJSON(w, http.StatusConflict, ms, current,
				"stale revision: document changed in the background")
			return
		}
		doc, newRev := st.replaceLayout(req.Device, req.Layout)
		writeJSON(w, http.StatusOK, ms, map[string]interface{}{
			"rev": newRev, "doc": doc, "savedDevice": req.Device,
		}, "")
	})

	// Simulates a background editor persisting a change while this
	// user is still editing. Query ?device=mobile targets one layout.
	mux.HandleFunc("POST /api/simulate-remote", func(w http.ResponseWriter, r *http.Request) {
		ms := delay(queryMS(r))
		device := r.URL.Query().Get("device")
		if !isDevice(device) {
			device = "mobile"
		}
		doc := st.simulateRemoteChange(device)
		writeJSON(w, http.StatusOK, ms, doc, "")
	})

	// Test-only reset to the seed document.
	mux.HandleFunc("POST /api/reset", func(w http.ResponseWriter, r *http.Request) {
		ms := delay(queryMS(r))
		st.mu.Lock()
		st.doc = seedDoc()
		st.mu.Unlock()
		writeJSON(w, http.StatusOK, ms, st.snapshot(), "")
	})

	// Serve the static web/ directory regardless of the CWD.
	webDir := filepath.Join(execDir(), "web")
	mux.Handle("GET /", http.FileServer(http.Dir(webDir)))
	return mux
}

func execDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	// `go run` places the binary in a temp dir; walk up to the module
	// root by trying the working directory first, then the exe dir.
	candidates := []string{".", "..", filepath.Dir(exe), filepath.Join(filepath.Dir(exe), "..")}
	for _, c := range candidates {
		if _, err := os.Stat(filepath.Join(c, "web", "index.html")); err == nil {
			abs, _ := filepath.Abs(c)
			return abs
		}
	}
	abs, _ := filepath.Abs(".")
	return abs
}
