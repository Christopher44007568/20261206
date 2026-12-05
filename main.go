package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

type Validation struct {
	MinLength *int     `json:"minLength,omitempty"`
	MaxLength *int     `json:"maxLength,omitempty"`
	Pattern   string   `json:"pattern,omitempty"`
	Min       *float64 `json:"min,omitempty"`
	Max       *float64 `json:"max,omitempty"`
}

type Field struct {
	ID          string     `json:"id"`
	Label       string     `json:"label"`
	Type        string     `json:"type"`
	Required    bool       `json:"required"`
	Placeholder string     `json:"placeholder,omitempty"`
	Options     []string   `json:"options,omitempty"`
	Validation  Validation `json:"validation,omitempty"`
}

type Rule struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`
	FieldIDs []string `json:"fieldIds"`
	Params   string   `json:"params,omitempty"`
	Active   bool     `json:"active"`
}

type Layout struct {
	Columns    int    `json:"columns"`
	Gap        int    `json:"gap"`
	LabelAlign string `json:"labelAlign"`
}

type Config struct {
	Layout Layout  `json:"layout"`
	Fields []Field `json:"fields"`
	Rules  []Rule  `json:"rules"`
}

type Version struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	CreatedAt time.Time `json:"createdAt"`
	Config    Config    `json:"config"`
}

type store struct {
	mu       sync.RWMutex
	versions []Version
	seq      int
}

func iptr(v int) *int         { return &v }
func fptr(v float64) *float64 { return &v }

func newStore() *store {
	s := &store{}
	seed := Config{
		Layout: Layout{Columns: 1, Gap: 12, LabelAlign: "top"},
		Fields: []Field{
			{ID: "f_name", Label: "姓名", Type: "text", Required: true, Placeholder: "请输入姓名",
				Validation: Validation{MinLength: iptr(2), MaxLength: iptr(10)}},
			{ID: "f_age", Label: "年龄", Type: "number",
				Validation: Validation{Min: fptr(0), Max: fptr(120)}},
		},
		Rules: []Rule{},
	}
	s.add("初始版本", seed)
	return s
}

func (s *store) add(label string, cfg Config) Version {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	v := Version{
		ID:        fmt.Sprintf("v%03d", s.seq),
		Label:     label,
		CreatedAt: time.Now(),
		Config:    cfg,
	}
	s.versions = append(s.versions, v)
	return v
}

func (s *store) list() []Version {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Version, len(s.versions))
	copy(out, s.versions)
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}

func (s *store) get(id string) (Version, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, v := range s.versions {
		if v.ID == id {
			return v, true
		}
	}
	return Version{}, false
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

// validateConfig 校验配置结构，供预览“运行失败”判定使用。
func validateConfig(cfg Config) error {
	if cfg.Layout.Columns < 1 || cfg.Layout.Columns > 4 {
		return fmt.Errorf("layout.columns 必须在 1-4 之间")
	}
	seen := map[string]bool{}
	for _, f := range cfg.Fields {
		if f.ID == "" || f.Label == "" {
			return fmt.Errorf("字段缺少 id 或 label")
		}
		if seen[f.ID] {
			return fmt.Errorf("字段 id 重复: %s", f.ID)
		}
		seen[f.ID] = true
		switch f.Type {
		case "text", "number", "select", "checkbox", "date", "textarea":
		default:
			return fmt.Errorf("字段 %s 类型非法: %s", f.ID, f.Type)
		}
		if f.Type == "select" && len(f.Options) == 0 {
			return fmt.Errorf("下拉字段 %s 缺少 options", f.ID)
		}
	}
	return nil
}

func main() {
	st := newStore()
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/versions", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, st.list())
	})
	mux.HandleFunc("POST /api/versions", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Label  string `json:"label"`
			Config Config `json:"config"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "请求体非法: "+err.Error())
			return
		}
		if err := validateConfig(body.Config); err != nil {
			writeErr(w, http.StatusBadRequest, "配置非法: "+err.Error())
			return
		}
		if strings.TrimSpace(body.Label) == "" {
			body.Label = "未命名版本"
		}
		writeJSON(w, http.StatusCreated, st.add(body.Label, body.Config))
	})
	mux.HandleFunc("GET /api/versions/{id}", func(w http.ResponseWriter, r *http.Request) {
		v, ok := st.get(r.PathValue("id"))
		if !ok {
			writeErr(w, http.StatusNotFound, "版本不存在")
			return
		}
		writeJSON(w, http.StatusOK, v)
	})
	mux.HandleFunc("POST /api/boundary", handleBoundary)
	mux.HandleFunc("POST /api/diff", handleDiff)
	mux.HandleFunc("POST /api/validate", func(w http.ResponseWriter, r *http.Request) {
		var cfg Config
		if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
			writeErr(w, http.StatusBadRequest, "配置解析失败: "+err.Error())
			return
		}
		if err := validateConfig(cfg); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.Handle("/", http.FileServer(http.Dir("static")))

	addr := "127.0.0.1:8321"
	log.Printf("表单配置预览器已启动: http://%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}
