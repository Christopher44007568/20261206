// Package store 负责把摘要器界面的后台写回与审计事件真实持久化到本地磁盘。
// 写回采用“同目录临时文件 -> Write -> Sync 文件 -> 原子 Rename -> Sync 目录”，
// 只有整条链路完成后才返回 persisted=true/fsynced=true，界面据此才能显示“完成”。
package store

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Receipt 是一次真实落盘的核对凭证。
type Receipt struct {
	OK              bool   `json:"ok"`
	Persisted       bool   `json:"persisted"`
	Fsynced         bool   `json:"fsynced"`
	Path            string `json:"path"`
	Bytes           int    `json:"bytes"`
	SHA256          string `json:"sha256"`
	WrittenAtUnixMs int64  `json:"writtenAtUnixMs"`
}

// Disk 是受互斥锁保护的本地文件存储。
type Disk struct {
	dir string
	mu  sync.Mutex
}

// New 创建（或确认存在）数据目录。
func New(dir string) (*Disk, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	return &Disk{dir: dir}, nil
}

// Dir 返回数据目录路径。
func (d *Disk) Dir() string { return d.dir }

// WriteAtomic 将 payload 原子写入 name，并在返回前完成文件与目录的 fsync。
func (d *Disk) WriteAtomic(name string, payload []byte) (Receipt, error) {
	d.mu.Lock()
	defer d.mu.Unlock()

	finalPath := filepath.Join(d.dir, name)
	tmp, err := os.CreateTemp(d.dir, name+".tmp-*")
	if err != nil {
		return Receipt{}, err
	}
	tmpName := tmp.Name()
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := tmp.Write(payload); err != nil {
		_ = tmp.Close()
		return Receipt{}, err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return Receipt{}, err
	}
	if err := tmp.Close(); err != nil {
		return Receipt{}, err
	}
	if err := os.Rename(tmpName, finalPath); err != nil {
		return Receipt{}, err
	}
	if err := syncDirectory(d.dir); err != nil {
		return Receipt{}, err
	}
	committed = true

	sum := sha256.Sum256(payload)
	return Receipt{
		OK:              true,
		Persisted:       true,
		Fsynced:         true,
		Path:            filepath.ToSlash(finalPath),
		Bytes:           len(payload),
		SHA256:          hex.EncodeToString(sum[:]),
		WrittenAtUnixMs: time.Now().UnixMilli(),
	}, nil
}

// ReadFile 读取已落盘文件。
func (d *Disk) ReadFile(name string) ([]byte, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return os.ReadFile(filepath.Join(d.dir, name))
}

// AppendJSONL 把一条事件以 JSON Lines 追加到 name，并 fsync 保证审计不丢。
func (d *Disk) AppendJSONL(name string, event any) (int, error) {
	d.mu.Lock()
	defer d.mu.Unlock()

	line, err := json.Marshal(event)
	if err != nil {
		return 0, err
	}
	line = append(line, '\n')

	file, err := os.OpenFile(filepath.Join(d.dir, name), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return 0, err
	}
	if _, err := file.Write(line); err != nil {
		_ = file.Close()
		return 0, err
	}
	if err := file.Sync(); err != nil {
		_ = file.Close()
		return 0, err
	}
	if err := file.Close(); err != nil {
		return 0, err
	}
	return len(line), nil
}

// ReadJSONL 读取 JSONL 文件并返回每一行的原始 JSON；文件不存在时返回空切片。
func (d *Disk) ReadJSONL(name string) ([]json.RawMessage, error) {
	payload, err := d.ReadFile(name)
	if os.IsNotExist(err) {
		return []json.RawMessage{}, nil
	}
	if err != nil {
		return nil, err
	}
	lines := make([]json.RawMessage, 0)
	for _, line := range splitLines(payload) {
		if len(line) == 0 {
			continue
		}
		lines = append(lines, json.RawMessage(line))
	}
	return lines, nil
}

// Remove 删除数据目录中的指定文件（调试重置用）；不存在不算错误。
func (d *Disk) Remove(name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := os.Remove(filepath.Join(d.dir, name)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func syncDirectory(dir string) error {
	handle, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer handle.Close()
	return handle.Sync()
}

func splitLines(payload []byte) [][]byte {
	lines := make([][]byte, 0)
	start := 0
	for i, b := range payload {
		if b == '\n' {
			lines = append(lines, payload[start:i])
			start = i + 1
		}
	}
	if start < len(payload) {
		lines = append(lines, payload[start:])
	}
	return lines
}
