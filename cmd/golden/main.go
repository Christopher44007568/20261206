// Command golden regenerates test/fixtures/fixed-cases.golden.json from the
// Go canonical splitter. The Node parity tests and the browser parity panel
// compare their own implementation against this document.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"longtasksplitter/internal/splitter"
)

func main() {
	doc := splitter.GoldenDocument()
	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		panic(err)
	}
	out = append(out, '\n')

	path := "test/fixtures/fixed-cases.golden.json"
	if len(os.Args) > 1 {
		path = os.Args[1]
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		panic(err)
	}
	if err := os.WriteFile(path, out, 0o644); err != nil {
		panic(err)
	}
	fmt.Printf("wrote %s: %d fixed cases\n", path, len(doc.Cases))
}
