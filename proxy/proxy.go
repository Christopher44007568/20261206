package proxy

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/Christopher44007568/20261206/freeze"
)

// Proxy is an HTTP request broker for the page freeze/resume state machine.
// It negotiates a protocol version per request and always answers with the
// fixed Envelope structure, including deterministic sample responses.
type Proxy struct {
	registry *freeze.Registry
	mux      *http.ServeMux
	tracer   func() string
}

// New builds a Proxy backed by registry and registers its routes.
func New(registry *freeze.Registry) *Proxy {
	p := &Proxy{
		registry: registry,
		mux:      http.NewServeMux(),
		tracer:   defaultTracer,
	}
	p.routes()
	return p
}

func (p *Proxy) routes() {
	p.mux.HandleFunc("GET /v1/sample/freeze", p.handleSampleFreeze)
	p.mux.HandleFunc("POST /v1/pages/{pageID}/phases/hide", p.handleHide)
	p.mux.HandleFunc("POST /v1/pages/{pageID}/phases/sleep", p.handleSleep)
	p.mux.HandleFunc("POST /v1/pages/{pageID}/phases/leave", p.handleLeave)
	p.mux.HandleFunc("POST /v1/pages/{pageID}/resume", p.handleResume)
	p.mux.HandleFunc("POST /v1/pages/{pageID}/confirm", p.handleConfirm)
	p.mux.HandleFunc("POST /v1/pages/{pageID}/retry", p.handleRetry)
	p.mux.HandleFunc("POST /v1/pages/{pageID}/close", p.handleClose)
	p.mux.HandleFunc("GET /v1/pages/{pageID}/snapshot", p.handleSnapshot)
}

// ServeHTTP implements http.Handler.
func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p.mux.ServeHTTP(w, r)
}

// checkVersion validates the X-Client-Version header. On failure it writes an
// error envelope and returns false so the handler can stop processing.
func (p *Proxy) checkVersion(w http.ResponseWriter, r *http.Request) (string, bool) {
	clientVersion := r.Header.Get("X-Client-Version")
	if clientVersion == "" {
		clientVersion = r.URL.Query().Get("client_version")
	}
	if clientVersion == "" {
		p.write(w, http.StatusBadRequest, Envelope{
			OK: false, Code: codeInvalidVersion,
			Message: "missing client version; send X-Client-Version",
		})
		return "", false
	}
	if _, err := freeze.CompareVersions(clientVersion, freeze.MinSupportedVersion); err != nil {
		p.write(w, http.StatusBadRequest, Envelope{
			OK: false, Code: codeInvalidVersion,
			Message: fmt.Sprintf("invalid semantic version %q", clientVersion),
		})
		return "", false
	}
	if !freeze.IsSupported(clientVersion) {
		p.write(w, http.StatusUpgradeRequired, Envelope{
			OK: false, Code: codeUnsupported,
			Message: fmt.Sprintf("client %s is older than minimum %s",
				clientVersion, freeze.MinSupportedVersion),
		})
		return "", false
	}
	return clientVersion, true
}

func (p *Proxy) write(w http.ResponseWriter, status int, envelope Envelope) {
	if envelope.Protocol == "" {
		envelope.Protocol = freeze.ProtocolVersion
	}
	if envelope.SchemaVersion == "" {
		envelope.SchemaVersion = freeze.SchemaVersion
	}
	if envelope.TraceID == "" {
		envelope.TraceID = p.tracer()
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(envelope)
}

func (p *Proxy) ok(r *http.Request, pageID string, data interface{}) Envelope {
	return Envelope{
		OK: true, Code: codeOK, Message: "success",
		Protocol: freeze.ProtocolVersion, SchemaVersion: freeze.SchemaVersion,
		TraceID: p.tracer(), PageID: pageID, Timestamp: freeze.SystemClock{}.Now(),
		Data: data,
	}
}

func mapMachineError(err error) (int, string) {
	switch {
	case errors.Is(err, freeze.ErrMachineClosed):
		return http.StatusConflict, codeIllegalPhase
	case errors.Is(err, freeze.ErrIllegalTransition):
		return http.StatusConflict, codeIllegalPhase
	case errors.Is(err, freeze.ErrNotFrozen):
		return http.StatusConflict, codeIllegalPhase
	case errors.Is(err, freeze.ErrAlreadyResumed):
		return http.StatusOK, codeAlreadyResumed
	case errors.Is(err, freeze.ErrOperationNotFound):
		return http.StatusNotFound, codeNotFound
	case errors.Is(err, freeze.ErrOperationNotPending):
		return http.StatusConflict, codeNeedsConfirm
	default:
		return http.StatusInternalServerError, codeInternal
	}
}
