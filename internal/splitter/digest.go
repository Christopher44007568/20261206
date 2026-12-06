// Package splitter implements the deterministic "long task splitter" domain:
// fixed-case chunk planning, a cross-language stable digest, input version
// fingerprints and the affected-only change set used by incremental recompute.
//
// The digest format here is mirrored byte-for-byte by web/js/digest.js so the
// Go response service and the browser time-slice engine can be compared on
// the same fixed cases (the project's parity contract).
package splitter

import (
	"fmt"
	"strconv"
	"strings"
)

const (
	// AlgoTag names the canonical digest stream version. Bump it when the
	// computation shape changes; golden files are regenerated deliberately.
	AlgoTag = "LTS1"

	FNVOffset32 = uint32(2166136261) // 0x811c9dc5
	FNVPrime32  = uint32(16777619)   // 0x01000193

	// DefaultChunkWeight is the maximum abstract work weight per chunk.
	DefaultChunkWeight = 120
	// DefaultWorkRounds scales the deterministic per-chunk hashing work so a
	// large batch yields visible time slices without blocking any event loop.
	DefaultWorkRounds = 512
	// DefaultSliceMS is the requested time budget per interruptible slice.
	DefaultSliceMS = 16
)

// FNV1a32 returns the FNV-1a 32-bit digest of data.
func FNV1a32(data []byte) uint32 {
	return FNV1aUpdate(FNVOffset32, data)
}

// FNV1aUpdate continues an FNV-1a stream from h. Unsigned uint32 arithmetic
// wraps exactly like the JavaScript Math.imul-based implementation.
func FNV1aUpdate(h uint32, data []byte) uint32 {
	for _, b := range data {
		h = (h ^ uint32(b)) * FNVPrime32
	}
	return h
}

// HashHex renders an uint32 digest as eight lowercase hex digits.
func HashHex(h uint32) string { return fmt.Sprintf("%08x", h) }

// UnitInput is one long task (a batch item) fed to the splitter.
type UnitInput struct {
	ID    string `json:"id"`
	Title string `json:"title,omitempty"`
	// Weight is the abstract compute cost; it decides chunk spans.
	Weight int `json:"weight"`
	// Fault, when set to "transient-once", makes the first chunk attempt of
	// the unit fail deterministically so the review/retry flow is exercisable.
	Fault string `json:"fault,omitempty"`
}

// Input is an immutable-ish batch input snapshot with a monotonic version.
type Input struct {
	Version int         `json:"version"`
	CaseID  string      `json:"caseId,omitempty"`
	Units   []UnitInput `json:"units"`
}

// Chunk is one interruptible piece of a long unit.
type Chunk struct {
	ID     string `json:"id"`
	UnitID string `json:"unitId"`
	Index  int    `json:"index"`
	Count  int    `json:"count"`
	Span   int    `json:"span"`
	Digest string `json:"digest,omitempty"`
}

// ChunkSpec is the exact canonical input to the chunk digest. The JSON tags
// are part of the wire contract used by the parity panel.
type ChunkSpec struct {
	CaseID       string `json:"caseId"`
	InputVersion int    `json:"inputVersion"`
	UnitID       string `json:"unitId"`
	ChunkIndex   int    `json:"chunkIndex"`
	ChunkCount   int    `json:"chunkCount"`
	Span         int    `json:"span"`
	WorkRounds   int    `json:"workRounds"`
}

// ChunkSpecFor builds the spec for a planned chunk.
func ChunkSpecFor(in Input, c Chunk, workRounds int) ChunkSpec {
	if workRounds <= 0 {
		workRounds = DefaultWorkRounds
	}
	return ChunkSpec{
		CaseID:       in.CaseID,
		InputVersion: in.Version,
		UnitID:       c.UnitID,
		ChunkIndex:   c.Index,
		ChunkCount:   c.Count,
		Span:         c.Span,
		WorkRounds:   workRounds,
	}
}

// canonicalHeader is the fixed-order, newline-delimited stream header. Both
// implementations must keep this byte layout identical.
func canonicalHeader(s ChunkSpec) string {
	fields := []string{
		AlgoTag,
		s.CaseID,
		strconv.Itoa(s.InputVersion),
		s.UnitID,
		strconv.Itoa(s.ChunkIndex),
		strconv.Itoa(s.ChunkCount),
		strconv.Itoa(s.Span),
		strconv.Itoa(s.WorkRounds),
	}
	return strings.Join(fields, "\n") + "\n"
}

// ComputeChunk returns a copy of c with its deterministic result digest.
// The result depends only on the spec; identical inputs always yield the
// identical digest (the fixed-case parity guarantee).
func ComputeChunk(in Input, c Chunk, workRounds int) Chunk {
	spec := ChunkSpecFor(in, c, workRounds)
	h := FNV1a32([]byte(canonicalHeader(spec)))
	for r := 0; r < spec.WorkRounds; r++ {
		block := "r" + strconv.Itoa(r) + "|" + spec.UnitID +
			"|" + strconv.Itoa(spec.ChunkIndex) + "|" + strconv.Itoa(spec.Span) + "\n"
		h = FNV1aUpdate(h, []byte(block))
	}
	c.Digest = HashHex(h)
	return c
}

// PlanChunks splits one unit into deterministic chunks of at most
// chunkWeight weight. Spans are full chunkWeight except the final remainder.
func PlanChunks(u UnitInput, chunkWeight int) []Chunk {
	if chunkWeight <= 0 {
		chunkWeight = DefaultChunkWeight
	}
	total := u.Weight
	if total < 1 {
		total = 1
	}
	count := (total + chunkWeight - 1) / chunkWeight
	chunks := make([]Chunk, 0, count)
	for i := 0; i < count; i++ {
		span := chunkWeight
		if remaining := total - i*chunkWeight; remaining < span {
			span = remaining
		}
		chunks = append(chunks, Chunk{
			ID:     u.ID + "#c" + strconv.Itoa(i),
			UnitID: u.ID,
			Index:  i,
			Count:  count,
			Span:   span,
		})
	}
	return chunks
}

// PlanInput plans every chunk of every unit, in input order.
func PlanInput(in Input, chunkWeight int) []Chunk {
	var out []Chunk
	for _, u := range in.Units {
		out = append(out, PlanChunks(u, chunkWeight)...)
	}
	return out
}

// UnitFingerprint is the stable content hash of one unit; it drives the
// "only recompute affected content" decision.
func UnitFingerprint(u UnitInput) string {
	line := strings.Join([]string{
		u.ID,
		strconv.Itoa(u.Weight),
		u.Fault,
		u.Title,
	}, "\x1f") + "\n"
	return HashHex(FNV1a32([]byte(line)))
}

// InputFingerprint hashes the version plus every unit fingerprint in order.
func InputFingerprint(in Input) string {
	var b strings.Builder
	b.WriteString(AlgoTag)
	b.WriteString(":input:v")
	b.WriteString(strconv.Itoa(in.Version))
	b.WriteString("\n")
	for _, u := range in.Units {
		b.WriteString(u.ID)
		b.WriteString("=")
		b.WriteString(UnitFingerprint(u))
		b.WriteString("\n")
	}
	return HashHex(FNV1a32([]byte(b.String())))
}

// ChangeSet describes which units differ between two input revisions.
type ChangeSet struct {
	Added   []string `json:"added"`
	Changed []string `json:"changed"`
	Removed []string `json:"removed"`
	Same    []string `json:"same"`
}

// DiffInputs computes the truly affected units between old and new input.
// A unit whose fingerprint is unchanged is reused, never recomputed.
func DiffInputs(oldIn, newIn Input) ChangeSet {
	cs := ChangeSet{}
	oldByID := make(map[string]UnitInput, len(oldIn.Units))
	for _, u := range oldIn.Units {
		oldByID[u.ID] = u
	}
	newByID := make(map[string]UnitInput, len(newIn.Units))
	for _, u := range newIn.Units {
		newByID[u.ID] = u
		if old, ok := oldByID[u.ID]; !ok {
			cs.Added = append(cs.Added, u.ID)
		} else if UnitFingerprint(old) != UnitFingerprint(u) {
			cs.Changed = append(cs.Changed, u.ID)
		} else {
			cs.Same = append(cs.Same, u.ID)
		}
	}
	for _, u := range oldIn.Units {
		if _, ok := newByID[u.ID]; !ok {
			cs.Removed = append(cs.Removed, u.ID)
		}
	}
	return cs
}
