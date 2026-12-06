package failcenter

import (
	"bufio"
	"bytes"
	"os"
	"path/filepath"
	"sync"
)

// Journal is the durable append-only log backing a Center. An empty path
// produces a purely in-memory journal, which is handy for unit tests.
type Journal interface {
	Append(Event) error
	Replay(func(Event) error) error
	Close() error
}

type fileJournal struct {
	mu sync.Mutex
	f  *os.File
}

func openFileJournal(dir string) (*fileJournal, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "events.log")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	return &fileJournal{f: f}, nil
}

func (j *fileJournal) Append(e Event) error {
	raw, err := encodeEvent(e)
	if err != nil {
		return err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if _, err := j.f.Write(raw); err != nil {
		return err
	}
	// fsync so a rebuild after crash still sees every acknowledged event.
	return j.f.Sync()
}

func (j *fileJournal) Replay(handle func(Event) error) error {
	j.mu.Lock()
	path := j.f.Name()
	j.mu.Unlock()

	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	// Journal lines are small JSON objects, but allow generous headroom.
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		e, err := decodeEvent(line)
		if err != nil {
			return err
		}
		if err := handle(e); err != nil {
			return err
		}
	}
	return scanner.Err()
}

func (j *fileJournal) Close() error {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.f.Close()
}

type memJournal struct {
	mu     sync.Mutex
	events []Event
}

func (j *memJournal) Append(e Event) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.events = append(j.events, e)
	return nil
}

func (j *memJournal) Replay(handle func(Event) error) error {
	j.mu.Lock()
	snapshot := make([]Event, len(j.events))
	copy(snapshot, j.events)
	j.mu.Unlock()
	for _, e := range snapshot {
		if err := handle(e); err != nil {
			return err
		}
	}
	return nil
}

func (j *memJournal) Close() error { return nil }
