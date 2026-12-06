// Package simulator provides the deterministic Go interface simulator used by
// the request-retry console. It returns a fixed catalog of scripted samples
// while preserving the metadata the console needs for classification, retry
// strategy selection, attempt timelines and conflict/audit evidence.
package simulator

// Error categories understood by the retry console.
const (
	CategoryRetryable    = "retryable"     // 可重试失败：网络/5xx/429 等
	CategoryNeedsUser    = "needs_user"    // 需要用户处理：401/402/403/409 等
	CategoryNonRetryable = "non_retryable" // 非重试错误：400/404 等
	CategorySuccess      = "success"
)

// Action types describe the concrete handling entry exposed by the console.
type ActionType string

const (
	ActionNone            ActionType = "none"
	ActionReauth          ActionType = "reauth"           // 重新登录 / 刷新凭证
	ActionFixParams       ActionType = "fix_params"       // 修改请求参数
	ActionPayment         ActionType = "payment"          // 更新支付方式
	ActionPermission      ActionType = "permission"       // 申请权限
	ActionResolveConflict ActionType = "conflict"         // 处理版本冲突
	ActionInspectResource ActionType = "inspect_resource" // 检查资源标识
	ActionSupport         ActionType = "support"          // 联系支持 / 提交工单
)

// MetaCheck is a declarative remediation rule evaluated against request meta.
type MetaCheck struct {
	Key  string `json:"key"`
	Rule string `json:"rule"` // "nonempty" | "positive-int"
}

// Remediation describes the user action that turns a classified failure into
// a successful re-issue. The console renders the matching handling entry and
// sends the resulting metadata back to the simulator.
type Remediation struct {
	Action         ActionType        `json:"action"`
	Title          string            `json:"title"`
	Description    string            `json:"description"`
	Match          map[string]string `json:"match,omitempty"`  // exact meta key/value matches
	Checks         []MetaCheck       `json:"checks,omitempty"` // validated meta rules
	SuccessStatus  int               `json:"successStatus"`
	SuccessCode    string            `json:"successCode"`
	SuccessMessage string            `json:"successMessage"`
	SuccessData    map[string]any    `json:"successData,omitempty"`
}

// ScriptStep is one fixed response in a sample's scripted sequence. The server
// advances the script per unique attempt execution within a run.
type ScriptStep struct {
	Status       int               `json:"status"`
	Code         string            `json:"code"`
	Message      string            `json:"message"`
	DelayMS      int               `json:"delayMs"`
	Category     string            `json:"category"`
	RetryAfterMS int               `json:"retryAfterMs,omitempty"`
	Fields       map[string]string `json:"fields,omitempty"`
	Meta         map[string]string `json:"meta,omitempty"`
}

// Sample is a fixed simulator sample with the metadata retained by clients.
type Sample struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Description string            `json:"description"`
	Method      string            `json:"method"`
	Path        string            `json:"path"`
	Category    string            `json:"category"`
	Action      ActionType        `json:"action"`
	ActionLabel string            `json:"actionLabel"`
	Tags        []string          `json:"tags"`
	Script      []ScriptStep      `json:"script"`
	Remediation *Remediation      `json:"remediation,omitempty"`
	DefaultMeta map[string]string `json:"defaultMeta,omitempty"`
}

// SampleVersion is the catalog schema version, echoed in every response.
const SampleVersion = "samples-2026.12.06"

// FixedSamples is the one fixed sample set returned by the Go simulator.
func FixedSamples() []Sample {
	return []Sample{
		{
			ID:          "flaky-timeout",
			Name:        "偶发超时 · 失败 2 次后成功",
			Description: "前两次请求返回网关超时（UPSTREAM_TIMEOUT），第三次成功。用于验证指数退避与尝试记录。",
			Method:      "POST", Path: "/api/orders/query",
			Category: CategoryRetryable, Action: ActionNone, ActionLabel: "",
			Tags: []string{"retryable", "timeout", "scripted-3"},
			Script: []ScriptStep{
				{Status: 504, Code: "UPSTREAM_TIMEOUT", Message: "上游服务在 1200ms 内未响应", DelayMS: 220, Category: CategoryRetryable},
				{Status: 504, Code: "UPSTREAM_TIMEOUT", Message: "上游服务在 1200ms 内未响应", DelayMS: 180, Category: CategoryRetryable},
				{Status: 200, Code: "OK", Message: "订单查询成功", DelayMS: 120, Category: CategorySuccess},
			},
		},
		{
			ID:          "flaky-500",
			Name:        "服务端 500 · 失败 3 次后成功",
			Description: "连续三次内部错误后恢复，用于验证按尝试次数选择退避档位。",
			Method:      "POST", Path: "/api/invoices/render",
			Category: CategoryRetryable, Action: ActionNone,
			Tags: []string{"retryable", "5xx", "scripted-4"},
			Script: []ScriptStep{
				{Status: 500, Code: "INTERNAL_ERROR", Message: "渲染服务暂时不可用", DelayMS: 160, Category: CategoryRetryable},
				{Status: 500, Code: "INTERNAL_ERROR", Message: "渲染服务暂时不可用", DelayMS: 160, Category: CategoryRetryable},
				{Status: 500, Code: "INTERNAL_ERROR", Message: "渲染服务暂时不可用", DelayMS: 140, Category: CategoryRetryable},
				{Status: 200, Code: "OK", Message: "发票渲染完成", DelayMS: 130, Category: CategorySuccess},
			},
		},
		{
			ID:          "rate-limit-429",
			Name:        "限流 429 · 携带 Retry-After",
			Description: "返回 429 与 retryAfterMs，策略应优先采用服务端提示的等待时间。",
			Method:      "POST", Path: "/api/feed/publish",
			Category: CategoryRetryable, Action: ActionNone,
			Tags: []string{"retryable", "429", "retry-after"},
			Script: []ScriptStep{
				{Status: 429, Code: "RATE_LIMITED", Message: "触发频次限制，请按 Retry-After 等待", DelayMS: 120, Category: CategoryRetryable, RetryAfterMS: 600},
				{Status: 429, Code: "RATE_LIMITED", Message: "触发频次限制，请按 Retry-After 等待", DelayMS: 120, Category: CategoryRetryable, RetryAfterMS: 400},
				{Status: 200, Code: "OK", Message: "发布成功", DelayMS: 110, Category: CategorySuccess},
			},
		},
		{
			ID:          "bad-gateway-502",
			Name:        "网关 502 · 失败 1 次后成功",
			Description: "单次网关错误后即恢复，验证首次自动重试。",
			Method:      "GET", Path: "/api/catalog/items",
			Category: CategoryRetryable, Action: ActionNone,
			Tags: []string{"retryable", "5xx", "scripted-2"},
			Script: []ScriptStep{
				{Status: 502, Code: "BAD_GATEWAY", Message: "网关从上游收到无效响应", DelayMS: 150, Category: CategoryRetryable},
				{Status: 200, Code: "OK", Message: "目录数据返回成功", DelayMS: 100, Category: CategorySuccess},
			},
		},
		{
			ID:          "always-503",
			Name:        "持续 503 · 达到重试上限",
			Description: "始终返回 503，重试耗尽后控制台展示最后一次错误与“联系支持/提交工单”入口；携带工单后模拟器放行。",
			Method:      "POST", Path: "/api/reports/export",
			Category: CategoryRetryable, Action: ActionSupport, ActionLabel: "联系支持并提交工单",
			Tags: []string{"retryable", "exhausted", "terminal"},
			Script: []ScriptStep{
				{Status: 503, Code: "SERVICE_UNAVAILABLE", Message: "导出服务维护中，所有重试均被拒绝", DelayMS: 140, Category: CategoryRetryable},
			},
			Remediation: &Remediation{
				Action: ActionSupport, Title: "联系支持 · 提交故障工单",
				Description:   "重试已达上限。提交工单后，模拟器会把工单编号写入元数据并允许重新发起。",
				Match:         map[string]string{"supportTicket": "*"},
				SuccessStatus: 200, SuccessCode: "TICKET_ACCEPTED",
				SuccessMessage: "工单已受理，导出任务已重新排队",
				SuccessData:    map[string]any{"ticketId": "TKT-20261206-5001", "queuePosition": 1},
			},
		},
		{
			ID:          "auth-expired-401",
			Name:        "登录过期 401 · 需要重新登录",
			Description: "返回 401 AUTH_TOKEN_EXPIRED，属于“需要用户处理”，不自动重试；通过处理入口模拟重新登录后携带新凭证重新发起。",
			Method:      "GET", Path: "/api/profile/me",
			Category: CategoryNeedsUser, Action: ActionReauth, ActionLabel: "重新登录",
			Tags: []string{"needs-user", "401", "auth"},
			Script: []ScriptStep{
				{Status: 401, Code: "AUTH_TOKEN_EXPIRED", Message: "登录凭证已过期，请重新登录", DelayMS: 90, Category: CategoryNeedsUser},
			},
			Remediation: &Remediation{
				Action: ActionReauth, Title: "重新登录以刷新凭证",
				Description:   "模拟 OAuth 重新登录，获得短期凭证 fresh-token，随后以新凭证重新发起请求。",
				Match:         map[string]string{"authToken": "fresh-token"},
				SuccessStatus: 200, SuccessCode: "AUTH_OK",
				SuccessMessage: "凭证有效，已返回当前用户资料",
				SuccessData:    map[string]any{"userId": "u-10016", "name": "重试控制台用户", "roles": []string{"operator"}},
			},
			DefaultMeta: map[string]string{"authToken": "expired-token"},
		},
		{
			ID:          "payment-required-402",
			Name:        "支付方式失效 402 · 需要处理",
			Description: "返回 402 PAYMENT_REQUIRED，需要用户更新支付方式后才能继续。",
			Method:      "POST", Path: "/api/billing/charge",
			Category: CategoryNeedsUser, Action: ActionPayment, ActionLabel: "更新支付方式",
			Tags: []string{"needs-user", "402", "billing"},
			Script: []ScriptStep{
				{Status: 402, Code: "PAYMENT_REQUIRED", Message: "默认支付方式已失效，请更新后重试", DelayMS: 100, Category: CategoryNeedsUser},
			},
			Remediation: &Remediation{
				Action: ActionPayment, Title: "更新支付方式",
				Description:   "模拟绑定新的银行卡（尾号 4242），完成后重新发起扣款请求。",
				Match:         map[string]string{"paymentReady": "true"},
				SuccessStatus: 200, SuccessCode: "CHARGED",
				SuccessMessage: "扣款成功",
				SuccessData:    map[string]any{"chargeId": "ch-20261206-77", "amountCents": 19900},
			},
		},
		{
			ID:          "forbidden-403",
			Name:        "权限不足 403 · 需要申请权限",
			Description: "返回 403 FORBIDDEN，需要用户发起权限申请并获批准。",
			Method:      "GET", Path: "/api/admin/audit-logs",
			Category: CategoryNeedsUser, Action: ActionPermission, ActionLabel: "申请访问权限",
			Tags: []string{"needs-user", "403", "rbac"},
			Script: []ScriptStep{
				{Status: 403, Code: "FORBIDDEN", Message: "当前角色缺少 audit:read 权限", DelayMS: 90, Category: CategoryNeedsUser,
					Fields: map[string]string{"requiredScope": "audit:read"}},
			},
			Remediation: &Remediation{
				Action: ActionPermission, Title: "申请 audit:read 权限",
				Description:   "模拟管理员即时批准权限申请，批准结果写入请求元数据。",
				Match:         map[string]string{"permissionGranted": "true"},
				SuccessStatus: 200, SuccessCode: "OK",
				SuccessMessage: "权限已生效，审计日志可访问",
				SuccessData:    map[string]any{"scopes": []string{"audit:read", "audit:export"}},
			},
		},
		{
			ID:          "bad-request-400",
			Name:        "参数校验失败 400 · 不可重试",
			Description: "返回 400 VALIDATION_ERROR 及字段级错误；同参数重试无意义，需通过“修改请求参数”入口修正后重新发起。",
			Method:      "POST", Path: "/api/search",
			Category: CategoryNonRetryable, Action: ActionFixParams, ActionLabel: "修改请求参数",
			Tags: []string{"non-retryable", "400", "validation"},
			Script: []ScriptStep{
				{Status: 400, Code: "VALIDATION_ERROR", Message: "请求参数未通过校验", DelayMS: 80, Category: CategoryNonRetryable,
					Fields: map[string]string{"q": "关键词不能为空", "page": "页码必须是不小于 1 的整数"}},
			},
			Remediation: &Remediation{
				Action: ActionFixParams, Title: "修正查询参数",
				Description:   "编辑关键词与页码，校验通过后以新参数重新发起。",
				Checks:        []MetaCheck{{Key: "q", Rule: "nonempty"}, {Key: "page", Rule: "positive-int"}},
				SuccessStatus: 200, SuccessCode: "OK",
				SuccessMessage: "校验通过，返回搜索结果",
				SuccessData:    map[string]any{"hits": 3, "q": "retry console", "page": 1},
			},
			DefaultMeta: map[string]string{"q": "", "page": "0"},
		},
		{
			ID:          "not-found-404",
			Name:        "资源不存在 404 · 不可重试",
			Description: "返回 404 NOT_FOUND；重试不会改变结果，处理入口引导核对资源标识。",
			Method:      "GET", Path: "/api/resources/{id}",
			Category: CategoryNonRetryable, Action: ActionInspectResource, ActionLabel: "核对资源标识",
			Tags: []string{"non-retryable", "404"},
			Script: []ScriptStep{
				{Status: 404, Code: "NOT_FOUND", Message: "资源 res-missing-0001 不存在", DelayMS: 80, Category: CategoryNonRetryable},
			},
			Remediation: &Remediation{
				Action: ActionInspectResource, Title: "核对资源标识",
				Description:   "将资源 ID 改为有效的 res-ok-42 后重新发起。",
				Checks:        []MetaCheck{{Key: "resourceId", Rule: "nonempty"}},
				SuccessStatus: 200, SuccessCode: "OK",
				SuccessMessage: "资源存在",
				SuccessData:    map[string]any{"resourceId": "res-ok-42", "name": "重试控制台样例资源"},
			},
			DefaultMeta: map[string]string{"resourceId": "res-missing-0001"},
		},
		{
			ID:          "conflict-409",
			Name:        "版本冲突 409 · 需要用户处理",
			Description: "返回 409 VERSION_CONFLICT，需要用户在处理入口完成合并/确认。",
			Method:      "PUT", Path: "/api/documents/retry-policy",
			Category: CategoryNeedsUser, Action: ActionResolveConflict, ActionLabel: "处理版本冲突",
			Tags: []string{"needs-user", "409", "conflict"},
			Script: []ScriptStep{
				{Status: 409, Code: "VERSION_CONFLICT", Message: "文档已被其他入口修改，请基于最新版本合并", DelayMS: 100, Category: CategoryNeedsUser,
					Fields: map[string]string{"currentVersion": "v12", "baseVersion": "v11"}},
			},
			Remediation: &Remediation{
				Action: ActionResolveConflict, Title: "合并冲突并确认",
				Description:   "模拟查看差异并选择“保留双方修改”，确认后重新提交。",
				Match:         map[string]string{"conflictResolved": "true"},
				SuccessStatus: 200, SuccessCode: "MERGED",
				SuccessMessage: "冲突已合并，策略已保存",
				SuccessData:    map[string]any{"version": "v13", "merged": true},
			},
		},
		{
			ID:          "slow-late",
			Name:        "慢速响应 2.6s · 取消与迟到结果",
			Description: "响应耗时较长，用于演示取消任务；若结果在取消后才到达，控制模块按迟到结果记录且不复活任务。",
			Method:      "GET", Path: "/api/reports/slow",
			Category: CategoryRetryable, Action: ActionNone,
			Tags: []string{"slow", "cancel", "late"},
			Script: []ScriptStep{
				{Status: 200, Code: "SLOW_OK", Message: "慢速报表生成完成", DelayMS: 2600, Category: CategorySuccess,
					Meta: map[string]string{"reportId": "RPT-SLOW-0016"}},
			},
		},
	}
}

// SampleByID returns a copy of the sample and true when found.
func SampleByID(id string) (Sample, bool) {
	for _, s := range FixedSamples() {
		if s.ID == id {
			return s, true
		}
	}
	return Sample{}, false
}
