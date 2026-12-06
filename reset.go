package main

import (
	"path/filepath"
)

func (a *App) ResetDemo() error {
	a.mu.Lock()
	a.changes = map[string]*ChangeRecord{}
	a.order = nil
	a.seq = 0
	a.mu.Unlock()

	a.Ledger.Reset()
	a.Jobs.Reset()

	entries, err := componentFS.ReadDir("components")
	if err != nil {
		return &Fault{Code: "seed_missing", Message: "内嵌样例组件不存在：" + err.Error()}
	}
	root := DefaultRoot()
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		data, readErr := componentFS.ReadFile("components/" + entry.Name())
		if readErr != nil {
			return &Fault{Code: "seed_read_failed", Message: readErr.Error(), Path: entry.Name()}
		}
		target := filepath.Join(root, entry.Name())
		if writeErr := writeFileAtomic(target, string(data)); writeErr != nil {
			return writeErr
		}
	}
	return nil
}
