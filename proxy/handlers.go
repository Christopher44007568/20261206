package proxy

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/Christopher44007568/20261206/freeze"
)

func defaultTracer() string {
	var raw [8]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "trace-00000000"
	}
	return "trace-" + hex.EncodeToString(raw[:])
}

// SampleFreezeData is the deterministic payload embedded in sample responses.
type SampleFreezeData struct {
	Snapshot freeze.Snapshot `json:"snapshot"`
	Notes    []string        `json:"notes"`
}

// sampleFreeze returns a structurally fixed sample envelope. Only the trace id
// and timestamp vary; the snapshot content is constant so clients can diff
// schema versions reliably.
func (p *Proxy) handleSampleFreeze(w http.ResponseWriter, r *http.Request) {
	if _, ok := p.checkVersion(w, r); !ok {
		return
	}
	deadline := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	sample := freeze.Snapshot{
		SchemaVersion: freeze.SchemaVersion,
		PageID:        "sample-page",
		Phase:         freeze.PhaseSleep,
		TakenAt:       time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC),
		Drafts: map[string]freeze.Draft{
			"comment": {Field: "comment", Value: "draft text", UpdatedAt: time.Date(2026, 12, 6, 8, 59, 0, 0, time.UTC)},
		},
		Timers: map[string]freeze.Timer{
			"autosave": {Name: "autosave", Remaining: freeze.Duration{Duration: 250 * time.Millisecond}},
		},
		PendingOps: []freeze.PendingOperation{
			{
				ID: "op-safe-1", Kind: "prefetch", Payload: "/api/widgets",
				Safety: freeze.SafetySafe, Status: freeze.OpQueued,
				QueuedAt: time.Date(2026, 12, 6, 8, 58, 0, 0, time.UTC),
			},
			{
				ID: "op-danger-1", Kind: "payment", Payload: "order-77",
				Safety: freeze.SafetyDangerous, Status: freeze.OpNeedsConfirmation,
				QueuedAt: time.Date(2026, 12, 6, 8, 58, 30, 0, time.UTC),
				Deadline: deadline,
			},
		},
	}
	p.write(w, http.StatusOK, p.ok(r, sample.PageID, SampleFreezeData{
		Snapshot: sample,
		Notes: []string{
			"safe operations replay automatically",
			"dangerous operations require explicit confirmation",
		},
	}))
}

func (p *Proxy) handleHide(w http.ResponseWriter, r *http.Request) {
	p.phase(w, r, func(m *freeze.Machine) (freeze.Snapshot, error) { return m.Hide() })
}

func (p *Proxy) handleSleep(w http.ResponseWriter, r *http.Request) {
	p.phase(w, r, func(m *freeze.Machine) (freeze.Snapshot, error) { return m.Sleep() })
}

func (p *Proxy) handleLeave(w http.ResponseWriter, r *http.Request) {
	p.phase(w, r, func(m *freeze.Machine) (freeze.Snapshot, error) { return m.Leave() })
}

func (p *Proxy) phase(w http.ResponseWriter, r *http.Request, action func(*freeze.Machine) (freeze.Snapshot, error)) {
	if _, ok := p.checkVersion(w, r); !ok {
		return
	}
	machine := p.registry.Get(r.PathValue("pageID"))
	snapshot, err := action(machine)
	if err != nil {
		p.fail(w, r, machine.PageID(), err)
		return
	}
	p.write(w, http.StatusOK, p.ok(r, machine.PageID(), snapshot))
}

func (p *Proxy) handleResume(w http.ResponseWriter, r *http.Request) {
	if _, ok := p.checkVersion(w, r); !ok {
		return
	}
	machine := p.registry.Get(r.PathValue("pageID"))
	report, err := machine.Resume(r.Context())
	if err != nil && err != freeze.ErrAlreadyResumed {
		p.fail(w, r, machine.PageID(), err)
		return
	}
	envelope := p.ok(r, machine.PageID(), report)
	if err == freeze.ErrAlreadyResumed {
		envelope.Code = codeAlreadyResumed
		envelope.Message = "idempotent replay: returning cached report"
	}
	p.write(w, http.StatusOK, envelope)
}

// confirmRequest names the dangerous operation the user explicitly approved.
type confirmRequest struct {
	OpID string `json:"op_id"`
}

func (p *Proxy) handleConfirm(w http.ResponseWriter, r *http.Request) {
	if _, ok := p.checkVersion(w, r); !ok {
		return
	}
	body, ok := decode[confirmRequest](w, r)
	if !ok {
		return
	}
	machine := p.registry.Get(r.PathValue("pageID"))
	result, err := machine.ConfirmDangerous(r.Context(), body.OpID)
	if err != nil {
		p.fail(w, r, machine.PageID(), err)
		return
	}
	p.write(w, http.StatusOK, p.ok(r, machine.PageID(), result))
}

func (p *Proxy) handleRetry(w http.ResponseWriter, r *http.Request) {
	if _, ok := p.checkVersion(w, r); !ok {
		return
	}
	machine := p.registry.Get(r.PathValue("pageID"))
	report, err := machine.RetryFailed(r.Context())
	if err != nil {
		p.fail(w, r, machine.PageID(), err)
		return
	}
	p.write(w, http.StatusOK, p.ok(r, machine.PageID(), report))
}

func (p *Proxy) handleClose(w http.ResponseWriter, r *http.Request) {
	if _, ok := p.checkVersion(w, r); !ok {
		return
	}
	machine := p.registry.Get(r.PathValue("pageID"))
	history, err := machine.Close()
	if err != nil {
		p.fail(w, r, machine.PageID(), err)
		return
	}
	p.write(w, http.StatusOK, p.ok(r, machine.PageID(), map[string]interface{}{
		"phase":   freeze.PhaseClosed,
		"history": history,
	}))
}

func (p *Proxy) handleSnapshot(w http.ResponseWriter, r *http.Request) {
	if _, ok := p.checkVersion(w, r); !ok {
		return
	}
	machine, ok := p.registry.Lookup(r.PathValue("pageID"))
	if !ok {
		p.write(w, http.StatusNotFound, Envelope{OK: false, Code: codeNotFound, Message: "unknown page"})
		return
	}
	p.write(w, http.StatusOK, p.ok(r, machine.PageID(), machine.Snapshot()))
}

func (p *Proxy) fail(w http.ResponseWriter, r *http.Request, pageID string, err error) {
	status, code := mapMachineError(err)
	p.write(w, status, Envelope{
		OK: false, Code: code, Message: err.Error(),
		Protocol: freeze.ProtocolVersion, SchemaVersion: freeze.SchemaVersion,
		TraceID: p.tracer(), PageID: pageID, Timestamp: freeze.SystemClock{}.Now(),
	})
}

func decode[T any](w http.ResponseWriter, r *http.Request) (T, bool) {
	var body T
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return body, false
	}
	if len(raw) == 0 {
		return body, true
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(Envelope{OK: false, Code: codeBadRequest, Message: "invalid JSON: " + err.Error()})
		return body, false
	}
	return body, true
}
