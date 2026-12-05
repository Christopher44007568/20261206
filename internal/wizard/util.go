package wizard

import (
	"crypto/rand"
	"encoding/hex"
	"log"
	"net/http"
	"time"
)

// maybeFault simulates exception paths for the forward/backward navigation
// API. The client selects an alternate path with the X-Fault header:
//
//	FAULT_500     -> 500, retryable, client falls back to local reconcile
//	FAULT_TIMEOUT -> 504, retryable
//	FAULT_409     -> 409 stale lock, client must resync its history
//
// Save/cancel/clear never inject a history node, so faults still return the
// "historyAction=none" guidance via the fallback envelope.
func maybeFault(w http.ResponseWriter, r *http.Request) (bool, bool) {
	fault := r.Header.Get("X-Fault")
	if fault == "" {
		return false, false
	}
	switch fault {
	case "FAULT_500":
		writeFault(w, http.StatusInternalServerError, "FAULT_500",
			"simulated internal error on "+r.URL.Path, nil)
	case "FAULT_TIMEOUT":
		writeFault(w, http.StatusGatewayTimeout, "FAULT_TIMEOUT",
			"simulated timeout on "+r.URL.Path, nil)
	case "FAULT_409":
		writeFault(w, http.StatusConflict, "STALE_LOCK",
			"simulated stale lock; history must resync",
			map[string]interface{}{"resync": true})
	default:
		return false, false
	}
	return true, true
}

func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: 200}
		next.ServeHTTP(sw, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.Path, sw.status, time.Since(start))
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func randomID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
