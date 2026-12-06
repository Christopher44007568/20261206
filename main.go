package main

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"sync"
)

// Annotation 批注节点（路由层级：批次 -> 文档 -> 批注）
type Annotation struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Body    string `json:"body"`
	Status  string `json:"status"` // open / resolved
	Author  string `json:"author"`
	Deleted bool   `json:"deleted"`
	Version int    `json:"version"` // 并发修改依赖的版本号
}

// Document 文档节点
type Document struct {
	ID          string        `json:"id"`
	Title       string        `json:"title"`
	Deleted     bool          `json:"deleted"`
	Forbidden   bool          `json:"forbidden"` // 权限失效
	Annotations []*Annotation `json:"annotations"`
}

// Batch 审阅批次节点
type Batch struct {
	ID        string      `json:"id"`
	Title     string      `json:"title"`
	Deleted   bool        `json:"deleted"`
	Documents []*Document `json:"documents"`
}

// store 内存数据与可恢复队列
type store struct {
	mu      sync.Mutex
	bizID   string
	batches []*Batch
	queue   []*queuedEdit
	nextQ   int
}

// queuedEdit 依赖不满足时转入的可恢复队列项
type queuedEdit struct {
	ID          string `json:"id"`
	BatchID     string `json:"batch"`
	DocID       string `json:"doc"`
	AnnID       string `json:"ann"`
	Content     string `json:"content"`
	BaseVersion int    `json:"baseVersion"`
	Reason      string `json:"reason"`
}

func newStore() *store {
	return &store{
		bizID: "review-route-breadcrumb",
		batches: []*Batch{
			{
				ID: "batch-2026-q4", Title: "2026 Q4 合同审阅批次",
				Documents: []*Document{
					{
						ID: "doc-msa", Title: "主服务协议 MSA v3",
						Annotations: []*Annotation{
							{ID: "ann-liability", Title: "责任上限条款", Body: "责任上限建议调整为 12 个月费用。", Status: "open", Author: "li.wei", Version: 1},
							{ID: "ann-termination", Title: "终止通知期", Body: "终止通知期应由 30 天延长至 60 天。", Status: "open", Author: "wang.fang", Version: 1},
							{ID: "ann-removed", Title: "已删除的历史批注", Body: "该批注已被删除。", Status: "resolved", Author: "li.wei", Deleted: true, Version: 1},
						},
					},
					{
						ID: "doc-dpa", Title: "数据处理附录 DPA",
						Annotations: []*Annotation{
							{ID: "ann-retention", Title: "数据保留期限", Body: "保留期限需与监管要求对齐。", Status: "open", Author: "chen.jun", Version: 1},
						},
					},
					{ID: "doc-secret", Title: "保密附件（无权限）", Forbidden: true, Annotations: []*Annotation{}},
				},
			},
			{
				ID: "batch-2026-q3", Title: "2026 Q3 供应商审阅批次（已归档删除）",
				Deleted: true, Documents: []*Document{},
			},
		},
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func main() {
	s := newStore()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/samples/{bizID}", s.handleSamples)
	mux.HandleFunc("GET /api/route/resolve", s.handleResolve)
	mux.HandleFunc("POST /api/review-route/edits", s.handleEdit)
	mux.HandleFunc("GET /api/review-route/queue", s.handleQueue)
	mux.HandleFunc("POST /api/review-route/queue/{id}/retry", s.handleRetry)
	mux.HandleFunc("POST /api/debug/bump", s.handleBump)
	mux.Handle("/", http.FileServer(http.Dir("static")))
	addr := "127.0.0.1:8080"
	if p := os.Getenv("PORT"); p != "" {
		addr = "127.0.0.1:" + p
	}
	log.Printf("审阅路由面包屑联动 服务启动: http://%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}
