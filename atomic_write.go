package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
)

func sha256String(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

// stageTempFile creates and fully writes a temp file in the target directory,
// but does not rename it yet. This lets an import stage all files before commit.
func stageTempFile(path, content string) (string, error) {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".css-logical-preview-*")
	if err != nil {
		return "", &Fault{Code: "temp_write_failed", Message: "无法创建临时文件：" + err.Error(), Path: path}
	}
	tmpName := tmp.Name()
	if _, err := tmp.WriteString(content); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return "", &Fault{Code: "file_write_failed", Message: "写入临时文件失败：" + err.Error(), Path: path}
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return "", &Fault{Code: "file_sync_failed", Message: "同步临时文件失败：" + err.Error(), Path: path}
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return "", &Fault{Code: "file_close_failed", Message: "关闭临时文件失败：" + err.Error(), Path: path}
	}
	if err := os.Chmod(tmpName, 0o644); err != nil {
		_ = os.Remove(tmpName)
		return "", &Fault{Code: "file_chmod_failed", Message: "设置临时文件权限失败：" + err.Error(), Path: path}
	}
	return tmpName, nil
}

// writeFileAtomic writes a complete file via a same-directory temp file and
// rename. A validation/fault failure before this function means no target changes.
func writeFileAtomic(path, content string) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".css-logical-preview-*")
	if err != nil {
		return &Fault{Code: "temp_write_failed", Message: "无法创建临时文件：" + err.Error(), Path: path}
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.WriteString(content); err != nil {
		_ = tmp.Close()
		return &Fault{Code: "file_write_failed", Message: "写入临时文件失败：" + err.Error(), Path: path}
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return &Fault{Code: "file_sync_failed", Message: "同步临时文件失败：" + err.Error(), Path: path}
	}
	if err := tmp.Close(); err != nil {
		return &Fault{Code: "file_close_failed", Message: "关闭临时文件失败：" + err.Error(), Path: path}
	}
	if err := os.Chmod(tmpName, 0o644); err != nil {
		return &Fault{Code: "file_chmod_failed", Message: "设置临时文件权限失败：" + err.Error(), Path: path}
	}
	if err := os.Rename(tmpName, path); err != nil {
		return &Fault{Code: "file_rename_failed", Message: "替换目标文件失败：" + err.Error(), Path: path}
	}
	cleanup = false
	return nil
}

func pathMatchesFault(faultPath, rel, abs string) bool {
	p := filepath.ToSlash(strings.TrimSpace(faultPath))
	if p == "" {
		return false
	}
	rel = filepath.ToSlash(rel)
	abs = filepath.ToSlash(abs)
	if p == rel || p == abs || p == filepath.Base(rel) {
		return true
	}
	return len(p) > 0 && (strings.HasSuffix(rel, "/"+p) || strings.HasSuffix(rel, p) || strings.HasSuffix(abs, "/"+p))
}
