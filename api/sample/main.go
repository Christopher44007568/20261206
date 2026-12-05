package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"strconv"
	"strings"
)

// recordsResponse 不包含任何 selected/选择字段，
// 保证接口响应不会改变浏览器侧的页面选择。
type recordsResponse struct {
	APIVersion string   `json:"apiVersion"`
	Page       int      `json:"page"`
	PageSize   int      `json:"pageSize"`
	Total      int      `json:"total"`
	Items      []Record `json:"items"`
}

type versionResponse struct {
	APIVersion string `json:"apiVersion"`
	Service    string `json:"service"`
}

func main() {
	addr := flag.String("addr", ":8080", "HTTP 监听地址")
	webDir := flag.String("web", "../../web", "静态页面目录（相对工作目录）")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("/api/version", handleVersion)
	mux.HandleFunc("/api/records", handleRecords)
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))

	log.Printf("sample-api %s listening on %s (web: %s)", APIVersion, *addr, *webDir)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

// writeVersioned 统一写出带版本标识的 JSON 响应。
func writeVersioned(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Api-Version", APIVersion)
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		log.Printf("write response: %v", err)
	}
}

func handleVersion(w http.ResponseWriter, _ *http.Request) {
	writeVersioned(w, http.StatusOK, versionResponse{
		APIVersion: APIVersion,
		Service:    "browser-history-merger-sample",
	})
}

func handleRecords(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeVersioned(w, http.StatusMethodNotAllowed, map[string]string{
			"error": "only GET is supported",
		})
		return
	}

	q := strings.TrimSpace(r.URL.Query().Get("q"))
	page := atoiDefault(r.URL.Query().Get("page"), 1)
	pageSize := atoiDefault(r.URL.Query().Get("pageSize"), 10)
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 10
	}
	if pageSize > 100 {
		pageSize = 100
	}

	filtered := filterRecords(records(), q)
	items := paginate(filtered, page, pageSize)
	writeVersioned(w, http.StatusOK, recordsResponse{
		APIVersion: APIVersion,
		Page:       page,
		PageSize:   pageSize,
		Total:      len(filtered),
		Items:      items,
	})
}

func atoiDefault(raw string, fallback int) int {
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	return v
}
