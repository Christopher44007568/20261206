package main

import (
	"encoding/json"
	"log"
	"math/rand"
	"net/http"
	"os"
	"sync"
	"time"
)

// regionCities 是跨步骤字段依赖的数据源：步骤2 的 city 选项依赖步骤1 的 region。
var regionCities = map[string][]string{
	"华东": {"上海", "杭州", "南京", "苏州"},
	"华北": {"北京", "天津", "石家庄"},
	"华南": {"广州", "深圳", "厦门"},
}

// failTracker 让同一 key 的前 N 次请求确定性失败，便于演示前端重试。
var failTracker = struct {
	sync.Mutex
	remaining map[string]int
}{remaining: map[string]int{}}

func shouldFail(key string, times int) bool {
	failTracker.Lock()
	defer failTracker.Unlock()
	if failTracker.remaining[key] > 0 {
		failTracker.remaining[key]--
		return true
	}
	if _, ok := failTracker.remaining[key]; !ok && times > 0 {
		failTracker.remaining[key] = times - 1
		return true
	}
	return false
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, reason string) {
	writeJSON(w, status, map[string]string{"error": reason})
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// GET /api/options?region=华东 —— 跨步骤依赖选项；每个 region 前 2 次请求返回 503，驱动前端重试。
func handleOptions(w http.ResponseWriter, r *http.Request) {
	region := r.URL.Query().Get("region")
	if region == "" {
		writeErr(w, http.StatusBadRequest, "缺少 region 参数")
		return
	}
	cities, ok := regionCities[region]
	if !ok {
		writeErr(w, http.StatusNotFound, "未知区域: "+region)
		return
	}
	if shouldFail("options:"+region, 2) {
		writeErr(w, http.StatusServiceUnavailable, "模拟网络抖动：选项服务暂时不可用，请重试")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"region": region, "options": cities})
}

type record struct {
	ID     string `json:"id"`
	Region string `json:"region"`
	Title  string `json:"title"`
}

var records = []record{
	{ID: "R-1001", Region: "华东", Title: "华东区入网申请"},
	{ID: "R-1002", Region: "华北", Title: "华北区扩容申请"},
	{ID: "R-1003", Region: "华南", Title: "华南区迁移申请"},
	{ID: "R-1004", Region: "华东", Title: "华东区续约申请"},
}

// GET /api/records —— 批量面板数据源，前端后台轮询刷新。
func handleRecords(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"records":    records,
		"serverTime": time.Now().Format(time.RFC3339),
	})
}

type batchItem struct {
	RecordID string `json:"recordId"`
	Region   string `json:"region"`
	City     string `json:"city"`
}

type batchResult struct {
	RecordID string `json:"recordId"`
	OK       bool   `json:"ok"`
	Reason   string `json:"reason,omitempty"`
}

// POST /api/batch —— 批量处理跨步骤字段依赖器选中的多条记录。
func handleBatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Items []batchItem `json:"items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体不是合法 JSON: "+err.Error())
		return
	}
	if len(body.Items) == 0 {
		writeErr(w, http.StatusBadRequest, "items 为空：没有需要处理的记录")
		return
	}
	if shouldFail("batch", 1) {
		writeErr(w, http.StatusBadGateway, "模拟上游故障：批量通道暂不可用，请重试")
		return
	}
	results := make([]batchResult, 0, len(body.Items))
	for _, it := range body.Items {
		res := batchResult{RecordID: it.RecordID}
		cities, ok := regionCities[it.Region]
		switch {
		case !ok:
			res.Reason = "记录所属区域不存在: " + it.Region
		case it.City == "":
			res.Reason = "缺少依赖字段 city 的选择"
		case !contains(cities, it.City):
			res.Reason = "city 与 region 不匹配: " + it.City + " 不属于 " + it.Region
		case rand.Intn(10) < 2:
			res.Reason = "下游风控校验超时（随机故障），可重新提交"
		default:
			res.OK = true
		}
		results = append(results, res)
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

// POST /api/validate —— 步骤恢复后的服务端复核。
func handleValidate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		StepID string            `json:"stepId"`
		Values map[string]string `json:"values"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体不是合法 JSON: "+err.Error())
		return
	}
	errs := map[string]string{}
	for k, v := range body.Values {
		if v == "" {
			errs[k] = "必填项为空"
		}
	}
	if region := body.Values["region"]; region != "" {
		if city := body.Values["city"]; city != "" && !contains(regionCities[region], city) {
			errs["city"] = "city 不在 region 可选范围内"
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"valid": len(errs) == 0, "errors": errs})
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/options", handleOptions)
	mux.HandleFunc("GET /api/records", handleRecords)
	mux.HandleFunc("POST /api/batch", handleBatch)
	mux.HandleFunc("POST /api/validate", handleValidate)
	mux.Handle("/", http.FileServer(http.Dir("web")))

	addr := ":" + envOr("PORT", "8080")
	log.Printf("样例接口与前端已启动: http://localhost%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
