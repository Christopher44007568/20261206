package main

import (
	"encoding/json"
	"net/http"
	"strconv"
)

var dataset = boundaryRows()

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// handleData exposes the boundary dataset so the page can compare
// layouts locally.
func handleData(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, Dataset{Version: versionOf(Config{}, dataset), Rows: dataset})
}

// handlePreview renders a preview for one config.
func handlePreview(w http.ResponseWriter, r *http.Request) {
	var cfg Config
	if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体不是合法 JSON")
		return
	}
	norm, err := cfg.normalize()
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, render(norm, dataset))
}

// handleExport re-confirms that content has not changed since the preview
// (version check) before producing the actual file bytes.
func handleExport(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Config  Config `json:"config"`
		Version string `json:"version"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体不是合法 JSON")
		return
	}
	norm, err := req.Config.normalize()
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	rendered := render(norm, dataset)
	if req.Version == "" || req.Version != rendered.Version {
		// Content drifted since the preview: refuse to generate the file.
		writeJSON(w, http.StatusConflict, map[string]string{
			"error":          "内容已变化，请重新预览后再导出",
			"currentVersion": rendered.Version,
		})
		return
	}
	body := ""
	for _, s := range rendered.Sections {
		body += s.Content
	}
	if norm.Format == "html" {
		body = "<!doctype html><html><head><meta charset=\"utf-8\"><title>export</title></head><body><table>" + body + "</table></body></html>"
	}
	w.Header().Set("Content-Type", rendered.Mime+"; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename=\""+rendered.Filename+"\"")
	w.Header().Set("X-Content-Version", rendered.Version)
	_, _ = w.Write([]byte(body))
}

// handleBatchPreview previews multiple records. Contradictory inputs are
// rejected with 409 instead of being silently merged.
func handleBatchPreview(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Items []BatchItem `json:"items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体不是合法 JSON")
		return
	}
	if len(req.Items) == 0 {
		writeErr(w, http.StatusBadRequest, "批量请求不能为空")
		return
	}
	if conflicts := detectConflicts(req.Items); len(conflicts) > 0 {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":     "批量输入存在矛盾，未执行合并",
			"conflicts": conflicts,
		})
		return
	}
	results := make([]Rendered, 0, len(req.Items))
	for _, it := range req.Items {
		norm, _ := it.Config.normalize()
		rendered := render(norm, dataset)
		rendered.Sections = append([]Section{{Key: "batch-id", Content: strconv.Itoa(it.ID)}}, rendered.Sections...)
		results = append(results, rendered)
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}
