package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteAtomicPersistsAndReceiptMatches(t *testing.T) {
	disk, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New 失败: %v", err)
	}
	payload := []byte(`{"kind":"selection-snapshot","selectedIds":["REC-0001","REC-0002"]}`)
	receipt, err := disk.WriteAtomic("writeback.json", payload)
	if err != nil {
		t.Fatalf("WriteAtomic 失败: %v", err)
	}
	if !receipt.Persisted || !receipt.Fsynced || !receipt.OK {
		t.Fatalf("回执未确认持久化/fsync: %+v", receipt)
	}
	if receipt.Bytes != len(payload) || len(receipt.SHA256) != 64 {
		t.Fatalf("回执字节/校验和异常: %+v", receipt)
	}
	onDisk, err := os.ReadFile(filepath.Join(disk.Dir(), "writeback.json"))
	if err != nil {
		t.Fatalf("落盘文件不存在: %v", err)
	}
	if string(onDisk) != string(payload) {
		t.Fatalf("磁盘内容与写入不一致\n got: %s\nwant: %s", onDisk, payload)
	}
	entries, _ := os.ReadDir(disk.Dir())
	for _, entry := range entries {
		if strings.Contains(entry.Name(), ".tmp-") {
			t.Fatalf("残留临时文件: %s", entry.Name())
		}
	}
}

func TestAppendAndReadJSONL(t *testing.T) {
	disk, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New 失败: %v", err)
	}
	if _, err := disk.AppendJSONL("audit.jsonl", map[string]any{"type": "late-result-after-unmount", "entryId": "b"}); err != nil {
		t.Fatalf("AppendJSONL 1 失败: %v", err)
	}
	if _, err := disk.AppendJSONL("audit.jsonl", map[string]any{"type": "summarizer-unmounted", "entryId": "b"}); err != nil {
		t.Fatalf("AppendJSONL 2 失败: %v", err)
	}
	lines, err := disk.ReadJSONL("audit.jsonl")
	if err != nil {
		t.Fatalf("ReadJSONL 失败: %v", err)
	}
	if len(lines) != 2 {
		t.Fatalf("审计行数 = %d, 期望 2", len(lines))
	}
	var event map[string]any
	if err := json.Unmarshal(lines[0], &event); err != nil {
		t.Fatalf("首行不是合法 JSON: %v", err)
	}
	if event["type"] != "late-result-after-unmount" {
		t.Fatalf("首行事件类型 = %v", event["type"])
	}
	missing, err := disk.ReadJSONL("does-not-exist.jsonl")
	if err != nil || len(missing) != 0 {
		t.Fatalf("读取缺失 JSONL 应返回空切片, got len=%d err=%v", len(missing), err)
	}
}

func TestRemoveIsIdempotent(t *testing.T) {
	disk, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New 失败: %v", err)
	}
	if err := disk.Remove("writeback.json"); err != nil {
		t.Fatalf("删除不存在文件应成功: %v", err)
	}
	if _, err := disk.WriteAtomic("writeback.json", []byte("{}")); err != nil {
		t.Fatalf("写入失败: %v", err)
	}
	if err := disk.Remove("writeback.json"); err != nil {
		t.Fatalf("删除已存在文件失败: %v", err)
	}
	if _, err := os.Stat(filepath.Join(disk.Dir(), "writeback.json")); !os.IsNotExist(err) {
		t.Fatalf("文件仍存在或 Stat 异常: %v", err)
	}
}
