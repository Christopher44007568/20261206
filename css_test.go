package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMapPhysicalProperty(t *testing.T) {
	tests := []struct {
		physical string
		logical  string
		family   string
		axis     string
	}{
		{"margin-left", "margin-inline-start", "margin", "inline-start"},
		{"margin-right", "margin-inline-end", "margin", "inline-end"},
		{"padding-left", "padding-inline-start", "padding", "inline-start"},
		{"padding-right", "padding-inline-end", "padding", "inline-end"},
		{"border-left", "border-inline-start", "border", "inline-start"},
		{"border-right", "border-inline-end", "border", "inline-end"},
		{"border-left-width", "border-inline-start-width", "border", "inline-start"},
		{"border-right-style", "border-inline-end-style", "border", "inline-end"},
		{"border-left-color", "border-inline-start-color", "border", "inline-start"},
		{"left", "inset-inline-start", "position", "inline-start"},
		{"right", "inset-inline-end", "position", "inline-end"},
		{"border-top-left-radius", "border-start-start-radius", "border-radius", "start"},
	}
	for _, tt := range tests {
		logical, family, axis, rule, ok := mapPhysicalProperty(tt.physical)
		if !ok {
			t.Fatalf("mapPhysicalProperty(%q) returned ok=false", tt.physical)
		}
		if logical != tt.logical || family != tt.family || axis != tt.axis || rule == "" {
			t.Fatalf("mapPhysicalProperty(%q) = (%q,%q,%q,%q), want logical=%q family=%q axis=%q",
				tt.physical, logical, family, axis, rule, tt.logical, tt.family, tt.axis)
		}
	}
}

func writeTestComponent(t *testing.T, content string) string {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "component.css")
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

const sampleCSS = `.card {
  margin-left: 10px;
  margin-right: auto;
  padding-left: 2px;
  border-left: 1px solid red;
  border-right-width: 3px;
  text-align: left;
  float: right;
}

.nickname {
  direction: ltr;
}
`

func TestScanDirectoryMapsPropertiesAndValues(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	report, err := ScanDirectory(root)
	if err != nil {
		t.Fatal(err)
	}
	if report.Summary.Files != 1 || report.Summary.Replacements != 7 {
		t.Fatalf("summary = %+v, want 1 file / 7 replacements", report.Summary)
	}
	wantDecls := []string{
		"margin-inline-start: 10px;",
		"margin-inline-end: auto;",
		"padding-inline-start: 2px;",
		"border-inline-start: 1px solid red;",
		"border-inline-end-width: 3px;",
		"text-align: start;",
		"float: inline-end;",
	}
	for _, want := range wantDecls {
		if !strings.Contains(report.Files[0].MigratedContent, want) {
			t.Errorf("migrated content missing %q\n%s", want, report.Files[0].MigratedContent)
		}
	}
	for _, forbidden := range []string{"margin-left:", "margin-right:", "padding-left:", "border-left:", "border-right-width:", "text-align: left;", "float: right;"} {
		if strings.Contains(report.Files[0].MigratedContent, forbidden) {
			t.Errorf("migrated content still contains physical declaration %q", forbidden)
		}
	}
	byProperty := map[string]Replacement{}
	for _, r := range report.Replacements {
		byProperty[r.Property] = r
		if r.ID == "" || r.Line <= 0 {
			t.Fatalf("replacement missing id/line: %+v", r)
		}
	}
	if byProperty["text-align"].EditKind != "value" || byProperty["text-align"].NewText != "start" {
		t.Fatalf("text-align value mapping wrong: %+v", byProperty["text-align"])
	}
	if byProperty["float"].LogicalProperty != "float" || byProperty["float"].NewText != "inline-end" {
		t.Fatalf("float value mapping wrong: %+v", byProperty["float"])
	}
}

func TestImportFailureDoesNotModifyFiles(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	path := filepath.Join(root, "component.css")
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	app := NewApp()
	report, err := ScanDirectory(root)
	if err != nil {
		t.Fatal(err)
	}
	validID := report.Replacements[0].ID

	_, _, err = app.Import(ImportRequest{
		OperationID: "invalid-selection", Root: root,
		ReplacementIDs: []string{validID, "R-MISSING"},
	})
	if err == nil {
		t.Fatal("expected replacement_not_found error")
	}
	if fault, ok := err.(*Fault); !ok || fault.Code != "replacement_not_found" {
		t.Fatalf("error = %#v, want replacement_not_found", err)
	}
	after, _ := os.ReadFile(path)
	if string(after) != string(before) {
		t.Fatal("invalid import modified the component file")
	}

	_, _, err = app.Import(ImportRequest{
		OperationID: "fault-commit", Root: root,
		ReplacementIDs: []string{validID}, FaultPath: "stage:commit",
	})
	if err == nil {
		t.Fatal("expected injected commit fault")
	}
	after, _ = os.ReadFile(path)
	if string(after) != string(before) {
		t.Fatal("fault-path import modified the component file")
	}

	_, _, err = app.Import(ImportRequest{
		OperationID: "fault-file-path", Root: root,
		ReplacementIDs: []string{validID}, FaultPath: "component.css",
	})
	if err == nil {
		t.Fatal("expected file path fault")
	}
	after, _ = os.ReadFile(path)
	if string(after) != string(before) {
		t.Fatal("file-path fault import modified the component file")
	}
}

func TestImportOneThenRevertRestoresExactProperty(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	path := filepath.Join(root, "component.css")
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	app := NewApp()
	report, _ := ScanDirectory(root)
	var target Replacement
	for _, r := range report.Replacements {
		if r.Property == "margin-left" {
			target = r
		}
	}
	if target.ID == "" {
		t.Fatal("margin-left replacement not found")
	}
	imported, _, err := app.Import(ImportRequest{
		OperationID: "import-one", Entry: "web", Root: root,
		ReplacementIDs: []string{target.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if imported.AppliedCount != 1 || len(imported.Changes) != 1 {
		t.Fatalf("import response = %+v", imported)
	}
	changed, _ := os.ReadFile(path)
	if !strings.Contains(string(changed), "margin-inline-start: 10px;") {
		t.Fatalf("import did not migrate property:\n%s", changed)
	}
	changeID := imported.Changes[0].ID
	reverted, _, err := app.Revert(RevertRequest{
		OperationID: "revert-one", Entry: "web", ChangeID: changeID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if reverted.Change.Status != "reverted" {
		t.Fatalf("change status = %s", reverted.Change.Status)
	}
	restored, _ := os.ReadFile(path)
	if string(restored) != string(before) {
		t.Fatalf("revert did not restore exact original content\n--- got ---\n%s\n--- want ---\n%s", restored, before)
	}
	_, _, err = app.Revert(RevertRequest{OperationID: "revert-again", ChangeID: changeID})
	if err == nil {
		t.Fatal("expected duplicate revert to fail")
	}
	if fault, ok := err.(*Fault); !ok || fault.Code != "change_already_reverted" {
		t.Fatalf("duplicate revert error = %#v", err)
	}
}
