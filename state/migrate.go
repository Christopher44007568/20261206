package state

import (
	"encoding/json"
	"errors"
	"fmt"
)

// MigrationID identifies a single migration step.
type MigrationID string

// MigrationV1ToV2 is the only registered step for now.
const MigrationV1ToV2 MigrationID = "v1-to-v2"

// Result is the outcome of running a migration chain. The original input
// is never mutated; the caller decides when (or whether) to commit Next.
type Result struct {
	FromVersion int  `json:"fromVersion"`
	ToVersion   int  `json:"toVersion"`
	Next        *Doc `json:"next"`

	// Auto lists JSON pointers of fields migrated automatically.
	Auto []string `json:"auto,omitempty"`
	// Manual lists items that need a human decision; raw values are kept
	// under Next.Preserved so nothing is lost.
	Manual []PreservedItem `json:"manual,omitempty"`

	// Applied names the migration steps that actually ran. Empty means
	// the input was already current and the call was a no-op.
	Applied []MigrationID `json:"applied,omitempty"`
}

// v1Doc mirrors the legacy on-disk shape. Everything is raw so type
// mismatches are detected per-field instead of failing the whole decode.
type v1Doc struct {
	Filter json.RawMessage `json:"filter"`
	Sort   json.RawMessage `json:"sort"`
	Draft  json.RawMessage `json:"draft"`
	UI     json.RawMessage `json:"ui"`
}

// v1KnownFields are the top-level keys understood by the v1 schema.
var v1KnownFields = map[string]bool{
	"version": true, "filter": true, "sort": true, "draft": true, "ui": true,
}

// v1UIKeys maps legacy ui keys to their v2 prefs handling.
var v1UIKeys = map[string]bool{"sidebar": true, "density": true}

// Migrate runs every registered step needed to bring raw to CurrentVersion.
// It is pure: the same input always yields the same output, and documents
// already at the current version pass through unchanged (idempotent).
func Migrate(raw []byte, log *OpLog) (*Result, error) {
	doc, fromVersion, err := ParseDoc(raw)
	if err != nil {
		if log != nil {
			var pe *ParseError
			var offset int64
			if errors.As(err, &pe) {
				offset = pe.Offset
			}
			log.Error(OpParse, fromVersion, "/", offset, err.Error())
		}
		return nil, err
	}
	if log != nil {
		log.Add(OpParse, fromVersion, "/", 0, "parsed input document")
	}

	res := &Result{FromVersion: fromVersion, ToVersion: fromVersion, Next: doc}
	if fromVersion == CurrentVersion {
		if log != nil {
			log.Add(OpSkip, fromVersion, "/", 0, "already at current version, no-op")
		}
		return res, nil
	}
	if fromVersion != 1 {
		err := fmt.Errorf("unsupported source version %d", fromVersion)
		if log != nil {
			log.Error(OpMigrate, fromVersion, "/version", 0, err.Error())
		}
		return nil, err
	}

	next, err := migrateV1ToV2(raw, res, log)
	if err != nil {
		return nil, err // caller rolls back to the last committed version
	}
	res.Next = next
	res.ToVersion = CurrentVersion
	res.Applied = append(res.Applied, MigrationV1ToV2)
	return res, nil
}

func migrateV1ToV2(raw []byte, res *Result, log *OpLog) (*Doc, error) {
	var legacy map[string]json.RawMessage
	if err := json.Unmarshal(raw, &legacy); err != nil {
		if log != nil {
			log.Error(OpMigrate, 1, "/", 0, err.Error())
		}
		return nil, fmt.Errorf("decode v1 document: %w", err)
	}
	var v1 v1Doc
	if err := json.Unmarshal(raw, &v1); err != nil {
		if log != nil {
			log.Error(OpMigrate, 1, "/", 0, err.Error())
		}
		return nil, fmt.Errorf("decode v1 fields: %w", err)
	}

	next := &Doc{
		Version:   CurrentVersion,
		Preserved: &Preserved{Unknown: map[string]json.RawMessage{}},
		Legacy:    append(json.RawMessage(nil), raw...),
		Meta: &Meta{
			MigratedFrom:      1,
			AppliedMigrations: []string{string(MigrationV1ToV2)},
		},
	}
	auto := func(path string) {
		res.Auto = append(res.Auto, path)
		if log != nil {
			log.Add(OpMigrate, 1, path, 0, "migrated automatically")
		}
	}
	manual := func(path, reason string, rawVal json.RawMessage) {
		item := PreservedItem{Path: path, Reason: reason, Raw: rawVal}
		res.Manual = append(res.Manual, item)
		next.Preserved.Manual = append(next.Preserved.Manual, item)
		if log != nil {
			log.Add(OpPreserve, 1, path, 0, "needs manual handling: "+reason)
		}
	}
	corrupt := func(path, reason string, rawVal json.RawMessage) {
		item := PreservedItem{Path: path, Reason: reason, Raw: rawVal}
		next.Preserved.Corrupt = append(next.Preserved.Corrupt, item)
		if log != nil {
			log.Error(OpPreserve, 1, path, 0, "corrupt value preserved: "+reason)
		}
	}

	migrateFilter(v1.Filter, next, auto, manual)
	migrateSort(v1.Sort, next, auto, corrupt)
	migrateDraft(v1.Draft, next, auto, corrupt)
	migrateUI(v1.UI, next, auto, corrupt)

	// Anything not in the v1 schema is unknown: keep it verbatim.
	for key, val := range legacy {
		if !v1KnownFields[key] {
			next.Preserved.Unknown["/"+key] = val
			if log != nil {
				log.Add(OpPreserve, 1, "/"+key, 0, "unknown field preserved")
			}
		}
	}
	return next, nil
}
