package state

import (
	"encoding/json"
	"strings"
	"testing"
)

const legacyV1 = `{
  "version": 1,
  "filter": "status:open assignee:me",
  "sort": "-created,title",
  "draft": {"title": "bug report", "body": "steps...", "updated": 1700000000},
  "ui": {"sidebar": false, "density": "compact", "theme": "dark"},
  "legacyExtra": {"keep": [1, 2, 3]}
}`

func migrate(t *testing.T, raw string) (*Result, *OpLog) {
	t.Helper()
	log := NewOpLog()
	res, err := Migrate([]byte(raw), log)
	if err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	return res, log
}

func TestMigrateV1ToV2AutoFields(t *testing.T) {
	res, _ := migrate(t, legacyV1)
	next := res.Next

	if res.FromVersion != 1 || res.ToVersion != CurrentVersion {
		t.Fatalf("versions = %d -> %d", res.FromVersion, res.ToVersion)
	}
	wantFilters := []Filter{
		{Field: "status", Op: "eq", Value: "open"},
		{Field: "assignee", Op: "eq", Value: "me"},
	}
	if len(next.Filters) != len(wantFilters) {
		t.Fatalf("filters = %+v", next.Filters)
	}
	for i, f := range wantFilters {
		if next.Filters[i] != f {
			t.Errorf("filter[%d] = %+v, want %+v", i, next.Filters[i], f)
		}
	}
	// Stable order: declared sort order is preserved.
	if len(next.Sort) != 2 || next.Sort[0] != (SortKey{Key: "created", Order: "desc"}) ||
		next.Sort[1] != (SortKey{Key: "title", Order: "asc"}) {
		t.Errorf("sort = %+v", next.Sort)
	}
	if len(next.Drafts) != 1 || next.Drafts[0].Title != "bug report" || next.Drafts[0].UpdatedAt != 1700000000 {
		t.Errorf("drafts = %+v", next.Drafts)
	}
	if next.Prefs.SidebarVisible == nil || *next.Prefs.SidebarVisible != false {
		t.Errorf("sidebarVisible = %v", next.Prefs.SidebarVisible)
	}
	if next.Prefs.Density != "compact" {
		t.Errorf("density = %q", next.Prefs.Density)
	}
	if len(res.Auto) == 0 {
		t.Error("expected auto-migrated field list")
	}
}

func TestUnknownFieldsPreserved(t *testing.T) {
	res, _ := migrate(t, legacyV1)
	u := res.Next.Preserved.Unknown
	if _, ok := u["/legacyExtra"]; !ok {
		t.Errorf("unknown top-level field lost: %v", u)
	}
	if got := string(u["/ui/theme"]); got != `"dark"` {
		t.Errorf("unknown ui key = %s", got)
	}
	// The legacy structure itself is kept for manual export.
	if !json.Valid(res.Next.Legacy) {
		t.Error("legacy payload not preserved")
	}
}

func TestCorruptAndManualSeparated(t *testing.T) {
	raw := `{
	  "version": 1,
	  "filter": "status:open near~ broken",
	  "sort": 42,
	  "draft": "not-an-object",
	  "ui": {"sidebar": "yes"}
	}`
	res, _ := migrate(t, raw)
	p := res.Next.Preserved

	if len(res.Manual) != 1 || res.Manual[0].Path != "/filter" {
		t.Fatalf("manual = %+v", res.Manual)
	}
	if !strings.Contains(string(res.Manual[0].Raw), "near~") {
		t.Errorf("manual raw = %s", res.Manual[0].Raw)
	}
	// Valid fragment still migrated automatically.
	if len(res.Next.Filters) != 1 || res.Next.Filters[0].Value != "open" {
		t.Errorf("filters = %+v", res.Next.Filters)
	}
	paths := map[string]bool{}
	for _, c := range p.Corrupt {
		paths[c.Path] = true
	}
	for _, want := range []string{"/sort", "/draft", "/ui/sidebar"} {
		if !paths[want] {
			t.Errorf("corrupt path %s not preserved: %+v", want, p.Corrupt)
		}
	}
	// Corrupt raw values kept verbatim for export.
	for _, c := range p.Corrupt {
		if c.Path == "/sort" && string(c.Raw) != "42" {
			t.Errorf("corrupt sort raw = %s", c.Raw)
		}
	}
}

func TestMigrateIdempotent(t *testing.T) {
	first, _ := migrate(t, legacyV1)
	raw, err := first.Next.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	second, _ := migrate(t, string(raw))
	if len(second.Applied) != 0 {
		t.Errorf("second run applied migrations: %v", second.Applied)
	}
	again, _ := second.Next.Marshal()
	if string(raw) != string(again) {
		t.Errorf("re-run changed output:\n%s\nvs\n%s", raw, again)
	}
}

func TestMigrateUnsupportedVersionFails(t *testing.T) {
	log := NewOpLog()
	_, err := Migrate([]byte(`{"version":7}`), log)
	if err == nil {
		t.Fatal("expected error")
	}
	v, path, _, ok := log.LastErrorLocation()
	if !ok || v != 7 || path != "/version" {
		t.Errorf("error location = v%d %s ok=%v", v, path, ok)
	}
}

func TestMigrateInvalidJSONReportsOffset(t *testing.T) {
	log := NewOpLog()
	_, err := Migrate([]byte(`{"version":1,`), log)
	if err == nil {
		t.Fatal("expected error")
	}
	_, _, offset, ok := log.LastErrorLocation()
	if !ok || offset <= 0 {
		t.Errorf("offset = %d ok=%v", offset, ok)
	}
}
