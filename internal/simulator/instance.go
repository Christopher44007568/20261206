package simulator

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"sync"
	"time"
)

const (
	// Feature is the exact Chinese feature name used in the requirement.
	Feature = "表单重置撤销保护"
	// FeatureSlug is the URL-safe route identifier.
	FeatureSlug = "form-reset-undo-protection"
)

// Instance is the checkable object returned by the Go interface simulator.
// Every HTTP request receives a newly constructed Instance; concurrent calls
// therefore never share one mutable simulator object.
type Instance struct {
	InstanceID string    `json:"instanceId"`
	RequestID  string    `json:"requestId"`
	Feature    string    `json:"feature"`
	Sequence   uint64    `json:"sequence"`
	Nonce      string    `json:"nonce"`
	PID        int       `json:"pid"`
	CreatedAt  time.Time `json:"createdAt"`
	ResetGuard string    `json:"resetGuard"`
}

// Factory allocates monotonic sequence numbers and random nonces. It is safe
// for concurrent HTTP handlers.
type Factory struct {
	mu       sync.Mutex
	sequence uint64
	pid      int
}

func NewFactory() *Factory {
	return &Factory{pid: currentPID()}
}

func currentPID() int { return os.Getpid() }

func (f *Factory) New(requestID string) Instance {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	nonce := hex.EncodeToString(b)

	f.mu.Lock()
	f.sequence++
	seq := f.sequence
	pid := f.pid
	f.mu.Unlock()

	if requestID == "" {
		requestID = "req-" + nonce[:12]
	}
	now := time.Now().UTC()
	return Instance{
		InstanceID: fmt.Sprintf("guard-instance-%06d-%s", seq, nonce[:10]),
		RequestID:  requestID,
		Feature:    Feature,
		Sequence:   seq,
		Nonce:      nonce,
		PID:        pid,
		CreatedAt:  now,
		ResetGuard: fmt.Sprintf("reset-guard-%s", nonce[:16]),
	}
}

// CheckResult summarizes a concurrent verification batch.
type CheckResult struct {
	Feature      string     `json:"feature"`
	Requested    int        `json:"requested"`
	UniqueIDs    int        `json:"uniqueIds"`
	UniqueNonces int        `json:"uniqueNonces"`
	AllDistinct  bool       `json:"allDistinct"`
	Instances    []Instance `json:"instances"`
	CheckedAt    time.Time  `json:"checkedAt"`
}

// CheckConcurrent constructs instances in parallel using the same factory,
// mirroring concurrent requests arriving at the HTTP endpoint.
func CheckConcurrent(factory *Factory, count int) CheckResult {
	if count <= 0 {
		count = 8
	}
	if count > 200 {
		count = 200
	}
	instances := make([]Instance, count)
	var wg sync.WaitGroup
	for i := 0; i < count; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			instances[i] = factory.New(fmt.Sprintf("concurrent-%d-%d", time.Now().UnixNano(), i))
		}(i)
	}
	wg.Wait()
	ids := map[string]struct{}{}
	nonces := map[string]struct{}{}
	for _, in := range instances {
		ids[in.InstanceID] = struct{}{}
		nonces[in.Nonce] = struct{}{}
	}
	return CheckResult{
		Feature: Feature, Requested: count, UniqueIDs: len(ids), UniqueNonces: len(nonces),
		AllDistinct: len(ids) == count && len(nonces) == count, Instances: instances, CheckedAt: time.Now().UTC(),
	}
}
