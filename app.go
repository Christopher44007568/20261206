package main

import (
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type PreviewRequest struct {
	OperationID string `json:"operationId"`
	Entry       string `json:"entry"`
	Root        string `json:"root"`
	Direction   string `json:"direction"`
	FaultPath   string `json:"faultPath"`
	DelayMS     int    `json:"delayMs"`
}

type PreviewEnvelope struct {
	OperationID string      `json:"operationId"`
	Entry       string      `json:"entry"`
	Reused      bool        `json:"reused"`
	Report      *ScanReport `json:"report"`
}

func (p *PreviewEnvelope) RecordSummary() string {
	if p.Report == nil {
		return "预览完成"
	}
	return fmt.Sprintf("扫描 %d 个样式文件，发现 %d 条可迁移替换", p.Report.Summary.Files, p.Report.Summary.Replacements)
}

type ImportRequest struct {
	OperationID    string   `json:"operationId"`
	Entry          string   `json:"entry"`
	Root           string   `json:"root"`
	ReplacementIDs []string `json:"replacementIds"`
	FaultPath      string   `json:"faultPath"`
	DelayMS        int      `json:"delayMs"`
}

type FileWriteResult struct {
	Relative     string `json:"relative"`
	Path         string `json:"path"`
	BeforeSHA256 string `json:"beforeSha256"`
	AfterSHA256  string `json:"afterSha256"`
	Replacements int    `json:"replacements"`
	Bytes        int    `json:"bytes"`
}

type ChangeRecord struct {
	ID                string      `json:"id"`
	OperationID       string      `json:"operationId"`
	File              string      `json:"file"`
	RelativeFile      string      `json:"relativeFile"`
	ReplacementID     string      `json:"replacementId"`
	Selector          string      `json:"selector"`
	Property          string      `json:"property"`
	LogicalProperty   string      `json:"logicalProperty"`
	OriginalDecl      string      `json:"originalDeclaration"`
	MigratedDecl      string      `json:"migratedDeclaration"`
	Line              int         `json:"line"`
	Status            string      `json:"status"`
	AppliedAt         time.Time   `json:"appliedAt"`
	RevertedAt        *time.Time  `json:"revertedAt,omitempty"`
	RevertOperationID string      `json:"revertOperationId,omitempty"`
	BeforeSHA256      string      `json:"beforeSha256"`
	AfterSHA256       string      `json:"afterSha256"`
	Replacement       Replacement `json:"replacement"`
}

type ImportResponse struct {
	OperationID  string            `json:"operationId"`
	Entry        string            `json:"entry"`
	Reused       bool              `json:"reused"`
	ImportID     string            `json:"importId"`
	AppliedAt    time.Time         `json:"appliedAt"`
	AppliedCount int               `json:"appliedCount"`
	FileCount    int               `json:"fileCount"`
	Files        []FileWriteResult `json:"files"`
	Changes      []ChangeRecord    `json:"changes"`
	NextScan     *ScanReport       `json:"nextScan,omitempty"`
}

func (r *ImportResponse) RecordSummary() string {
	return fmt.Sprintf("原子导入 %d 条替换，写入 %d 个文件", r.AppliedCount, r.FileCount)
}

type RevertRequest struct {
	OperationID string `json:"operationId"`
	Entry       string `json:"entry"`
	ChangeID    string `json:"changeId"`
}

type RevertResponse struct {
	OperationID  string       `json:"operationId"`
	Entry        string       `json:"entry"`
	Reused       bool         `json:"reused"`
	Change       ChangeRecord `json:"change"`
	RestoredDecl string       `json:"restoredDeclaration"`
}

type App struct {
	Ledger  *Ledger
	Jobs    *JobManager
	mu      sync.Mutex
	changes map[string]*ChangeRecord
	order   []string
	seq     int
}

func NewApp() *App {
	app := &App{
		Ledger:  NewLedger(),
		changes: map[string]*ChangeRecord{},
	}
	app.Jobs = NewJobManager(app)
	return app
}

func normalizeEntry(entry string) string {
	entry = strings.TrimSpace(strings.ToLower(entry))
	switch entry {
	case "web", "cli", "api", "http":
		if entry == "http" {
			return "api"
		}
		return entry
	default:
		return "web"
	}
}

func ensureOperationID(prefix, supplied string) string {
	supplied = strings.TrimSpace(supplied)
	if supplied != "" {
		return supplied
	}
	return fmt.Sprintf("%s-%d-%d", prefix, time.Now().UnixNano(), appSeq())
}

var operationSeq int64

func appSeq() int64 {
	return atomic.AddInt64(&operationSeq, 1)
}
