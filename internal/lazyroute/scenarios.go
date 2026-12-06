package lazyroute

import (
	"net/http"
	"strconv"
	"time"
)

// Scenario ids understood by the mock server. The frontend classifier maps the
// resulting HTTP/module behavior to resource / code / version kinds.
const (
	ScenarioNormal      = "normal"
	ScenarioLateOK      = "late-ok"
	ScenarioCancelRace  = "cancel-race"
	ScenarioVersion     = "version"
	ScenarioResource502 = "resource-502"
	ScenarioResource503 = "resource-503"
	ScenarioAutoFail    = "auto-fail"
	ScenarioChunk404    = "chunk-404"
	ScenarioCodeFault   = "code-fault"
)

// DefaultLateDelayMS is the scripted latency for late-result scenarios.
const DefaultLateDelayMS = 1400

const lateDelayMS = DefaultLateDelayMS

type planResponse struct {
	RequestID           string `json:"requestId"`
	Seq                 int    `json:"seq"`
	Module              string `json:"module"`
	Route               string `json:"route"`
	PageCodeVersion     string `json:"pageCodeVersion"`
	ServerModuleVersion string `json:"serverModuleVersion"`
	Scenario            string `json:"scenario"`
	Entry               string `json:"entry"`
	ContentURL          string `json:"contentUrl"`
	DelayMS             int    `json:"delayMs"`
	GeneratedAt         string `json:"generatedAt"`
}

func (s *Server) handlePlan(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	module := orDefault(q.Get("module"), "drill-a")
	scenario := orDefault(q.Get("scenario"), ScenarioNormal)
	cycle := q.Get("cycle")
	script := q.Get("script")
	attempt, _ := strconv.Atoi(q.Get("attempt"))
	requestID := NewRequestID()
	label := scenario
	if script != "" {
		label = script + "-" + strconv.Itoa(attempt+1)
	} else {
		// Every plan attempt gets a stable ordered suffix so retries are
		// individually核对-able even when the client does not send a script.
		label = scenario + "-" + strconv.Itoa(attempt+1)
	}

	rec := s.Ledger.Begin(&Record{
		Module: module, Script: script, Scenario: scenario, Phase: "plan",
		RequestID: requestID, CycleToken: cycle, Attempt: attempt, Label: label,
		Method: r.Method, Path: r.URL.Path,
	})

	switch scenario {
	case ScenarioVersion:
		s.Ledger.Complete(rec.Seq, func(rec *Record) {
			rec.Status = http.StatusConflict
			rec.Kind = "version"
			rec.ErrorCode = "MODULE_VERSION_MISMATCH"
		})
		writeAPIError(w, http.StatusConflict, "MODULE_VERSION_MISMATCH",
			"版本不匹配：服务器模块版本 v9 与当前页面代码版本 v3 不一致，请刷新页面加载新代码",
			"plan", requestID,
			map[string]any{"pageVersion": PageCodeVersion, "serverVersion": "v9", "module": module})
		return
	case ScenarioResource503:
		s.completePlanFailure(rec.Seq, http.StatusServiceUnavailable, "RESOURCE_UNAVAILABLE")
		writeAPIError(w, http.StatusServiceUnavailable, "RESOURCE_UNAVAILABLE",
			"网络型资源失败：模块清单暂时不可用（HTTP 503）", "plan", requestID,
			map[string]any{"module": module})
		return
	case ScenarioResource502, ScenarioAutoFail:
		s.completePlanFailure(rec.Seq, http.StatusBadGateway, "RESOURCE_BAD_GATEWAY")
		writeAPIError(w, http.StatusBadGateway, "RESOURCE_BAD_GATEWAY",
			"网络型资源失败：模块清单请求被网关拒绝（HTTP 502）", "plan", requestID,
			map[string]any{"module": module, "attempt": attempt})
		return
	}

	entry := "/js/modules/drill-entry.js"
	serverVersion := PageCodeVersion
	switch scenario {
	case ScenarioChunk404:
		entry = "/js/modules/missing-chunk.js"
	case ScenarioCodeFault:
		entry = "/js/modules/broken-code.js"
	}
	delay := 0
	if scenario == ScenarioLateOK || scenario == ScenarioCancelRace {
		delay = s.LateDelay
		if delay <= 0 {
			delay = lateDelayMS
		}
	}
	contentURL := "/api/content?requestId=" + requestID +
		"&module=" + module + "&scenario=" + scenario + "&cycle=" + cycle +
		"&delayMs=" + strconv.Itoa(delay)

	s.Ledger.Complete(rec.Seq, func(rec *Record) {
		rec.Status = http.StatusOK
		rec.Kind = "ok"
	})
	writeJSON(w, http.StatusOK, planResponse{
		RequestID: requestID, Seq: rec.Seq, Module: module, Route: module,
		PageCodeVersion: PageCodeVersion, ServerModuleVersion: serverVersion,
		Scenario: scenario, Entry: entry, ContentURL: contentURL, DelayMS: delay,
		GeneratedAt: time.Now().Format("2006-01-02T15:04:05.000Z07:00"),
	})
}

func (s *Server) completePlanFailure(seq, status int, code string) {
	s.Ledger.Complete(seq, func(rec *Record) {
		rec.Status = status
		rec.Kind = "resource"
		rec.ErrorCode = code
	})
}

func (s *Server) handleContent(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	module := orDefault(q.Get("module"), "drill-a")
	scenario := orDefault(q.Get("scenario"), ScenarioNormal)
	cycle := q.Get("cycle")
	requestID := q.Get("requestId")
	if requestID == "" {
		requestID = NewRequestID()
	}
	delay, _ := strconv.Atoi(q.Get("delayMs"))
	if delay <= 0 && (scenario == ScenarioLateOK || scenario == ScenarioCancelRace) {
		delay = s.LateDelay
		if delay <= 0 {
			delay = lateDelayMS
		}
	}

	rec := s.Ledger.Begin(&Record{
		Module: module, Scenario: scenario, Phase: "content",
		RequestID: requestID, CycleToken: cycle, Label: "content:" + scenario,
		Method: r.Method, Path: r.URL.Path, DelayMS: delay,
	})

	// The scripted work always runs to its real completion even if the browser
	// canceled the fetch: the ledger must record the true late outcome.
	if delay > 0 {
		time.Sleep(time.Duration(delay) * time.Millisecond)
	}
	clientCanceled := r.Context().Err() != nil

	token := s.Tokens.Drill(module)
	late := scenario == ScenarioLateOK || scenario == ScenarioCancelRace
	if late {
		token = NewResultToken()
	}

	s.Ledger.Complete(rec.Seq, func(rec *Record) {
		rec.Status = http.StatusOK
		rec.Kind = "ok"
		rec.ResultToken = token
		rec.ClientCanceled = clientCanceled
	})

	body := contentBody(module, scenario, token, requestID, clientCanceled)
	writeJSON(w, http.StatusOK, body)
}

func contentBody(module, scenario, token, requestID string, canceled bool) map[string]any {
	title := "延迟路由加载错误恢复演练正文"
	paragraphs := []string{
		"这是由 Go mock server 按脚本返回的阅读内容，携带可核对的结果令牌。",
		"请在左侧核对面板比较 requestId、seq 与 resultToken，确认界面状态与真实结果一致。",
		"取消、重试、场景切换都不会清空阅读偏好表单中的字号、主题与批注。",
	}
	if scenario == ScenarioLateOK {
		title = "迟到结果核对正文"
		paragraphs = append([]string{"该结果在脚本延迟后才到达；界面展示的令牌必须与账本中的真实结果令牌相同。"}, paragraphs...)
	}
	if scenario == ScenarioCancelRace {
		title = "取消竞态核对正文"
		paragraphs = append([]string{"即使客户端已经取消，服务器仍会跑完脚本并把真实结果写入顺序账本。"}, paragraphs...)
	}
	if canceled {
		paragraphs = append(paragraphs, "本次内容请求在客户端取消后才完成，账本以 clientCanceled=true 记录该真实结果。")
	}
	return map[string]any{
		"module":       module,
		"title":        title,
		"codeVersion":  PageCodeVersion,
		"requestId":    requestID,
		"resultToken":  token,
		"scenario":     scenario,
		"clientCanceled": canceled,
		"paragraphs":   paragraphs,
	}
}

func (s *Server) handleArticle(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	article, ok := articles[key]
	if !ok {
		requestID := NewRequestID()
		rec := s.Ledger.Begin(&Record{
			Module: key, Scenario: "article", Phase: "article", RequestID: requestID,
			Label: "article:" + key, Method: r.Method, Path: r.URL.Path,
		})
		s.Ledger.Complete(rec.Seq, func(rec *Record) {
			rec.Status = http.StatusNotFound
			rec.Kind = "resource"
			rec.ErrorCode = "ARTICLE_NOT_FOUND"
		})
		writeAPIError(w, http.StatusNotFound, "ARTICLE_NOT_FOUND", "未知阅读路由："+key, "article", requestID, nil)
		return
	}
	requestID := NewRequestID()
	token := s.Tokens.Drill(key)
	rec := s.Ledger.Begin(&Record{
		Module: key, Scenario: "article", Phase: "article", RequestID: requestID,
		Label: "article:" + key, Method: r.Method, Path: r.URL.Path,
	})
	s.Ledger.Complete(rec.Seq, func(rec *Record) {
		rec.Status = http.StatusOK
		rec.Kind = "ok"
		rec.ResultToken = token
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"key": key, "title": article.title, "codeVersion": PageCodeVersion,
		"requestId": requestID, "resultToken": token, "paragraphs": article.paragraphs,
	})
}

type articleDef struct {
	title      string
	paragraphs []string
}

var articles = map[string]articleDef{
	"tech": {
		title: "科技前沿 · 延迟阅读",
		paragraphs: []string{
			"路由级懒加载把阅读模块拆成独立 ES Module，只有第一次进入科技阅读路由时才请求并求值。",
			"加载期间显示可取消的占位；资源、代码与版本三类失败分别归类，恢复动作只作用于失败模块。",
			"字号、主题与行距等偏好保存在外壳表单中，模块重建和路由往返都不会丢失这些选择。",
		},
	},
	"literature": {
		title: "文学阅读 · 延迟阅读",
		paragraphs: []string{
			"文学模块同样按哈希路由按需加载，正文由 Go mock server 提供并附带顺序账本令牌。",
			"迟到的结果不会覆盖已经确定的取消节点；核对面板展示服务器记录的真实结果。",
			"连续失败触发熔断后，只有用户手动重试才会以新令牌重建当前模块。",
		},
	},
	"history": {
		title: "历史长卷 · 延迟阅读",
		paragraphs: []string{
			"历史长卷路由独立加载自己的阅读模块，与演练区的 drill-a、drill-b 互不共享重建令牌。",
			"请求与返回在账本中按到达顺序编号，可用 seq 与 label 逐条核对。",
			"回到错误恢复页时，批注、书名、分类与滚动位置仍然保留。",
		},
	},
}

func orDefault(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
