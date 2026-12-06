package orchestrator

// 响应版本契约：所有测试端点都携带 version / responseVersion，
// 资源、决策与功能数组一律按 CanonicalKinds / FeatureOrder 的稳定顺序输出。
const (
	ServiceName     = "resource-failure-degradation-orchestrator"
	ResponseVersion = "rfo-response-v1"
	CatalogVersion  = "rfo-catalog-20261206-v1"
	SchemaVersion   = 1
)

// Kind 是四类被模拟的前端资源。
type Kind string

const (
	KindScript Kind = "script"
	KindStyle  Kind = "style"
	KindFont   Kind = "font"
	KindImage  Kind = "image"
)

// CanonicalKinds 是永不随用户优先级变化的稳定顺序。
var CanonicalKinds = []Kind{KindScript, KindStyle, KindFont, KindImage}

// Strategy 是单资源失败后可选的三条降级路径。
type Strategy string

const (
	StrategyAlternative Strategy = "alternative" // 替代资源
	StrategyPlaceholder Strategy = "placeholder" // 静态占位
	StrategyDisable     Strategy = "disable"     // 禁用功能
)

// Strategies 是稳定的路径选项顺序。
var Strategies = []Strategy{StrategyAlternative, StrategyPlaceholder, StrategyDisable}

// Mode 是资源在预览页中当前生效的可用状态。
type Mode string

const (
	ModePrimary           Mode = "primary"          // 主资源可用
	ModeAlt               Mode = "alt"              // 替代资源可用
	ModePlaceholder       Mode = "placeholder"      // 静态占位生效
	ModeDisabled          Mode = "disabled"         // 功能被禁用
	ModeRollbackPrimary   Mode = "rollback-primary" // 回滚到主资源最后可用快照
	ModeRollbackPlacehold Mode = "rollback-placeholder"
)

type Capability struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

// Stub 描述一个纯本地桩资源；URI 使用 local:// 协议，加载过程不发起网络请求。
type Stub struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	URI       string `json:"uri"`
	MediaType string `json:"mediaType"`
	Local     bool   `json:"local"`
}

type Feature struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Kind          Kind   `json:"kind"` // 主属资源
	CapabilityID  string `json:"capabilityId"`
	Composite     bool   `json:"composite"`
	DependsOn     []Kind `json:"dependsOn"` // 完整依赖集合（复合功能含多个资源）
	EntrySelector string `json:"entrySelector"`
	ReasonHint    string `json:"reasonHint"`
}

type Resource struct {
	Kind         Kind         `json:"kind"`
	Index        int          `json:"index"` // 稳定序号 1..4
	Name         string       `json:"name"`
	Title        string       `json:"title"`
	FailureLabel string       `json:"failureLabel"`
	Primary      Stub         `json:"primary"`
	Alternative  Stub         `json:"alternative"`
	Capabilities []Capability `json:"capabilities"`
	FeatureIDs   []string     `json:"featureIds"`
}

// Catalog 是 Go 测试端点下发的稳定目录。
type Catalog struct {
	Service         string     `json:"service"`
	Version         string     `json:"version"`
	ResponseVer     string     `json:"responseVersion"`
	SchemaVersion   int        `json:"schemaVersion"`
	Order           []Kind     `json:"order"`
	PriorityDefault []Kind     `json:"priorityDefault"`
	Strategies      []Strategy `json:"strategies"`
	Resources       []Resource `json:"resources"`
	Features        []Feature  `json:"features"`
}

func kindIndex(k Kind) int {
	for i, c := range CanonicalKinds {
		if c == k {
			return i
		}
	}
	return len(CanonicalKinds)
}

// ResourceCatalog 返回固定顺序的四类资源目录（map 不参与序列化顺序）。
func ResourceCatalog() Catalog {
	return Catalog{
		Service:         ServiceName,
		Version:         CatalogVersion,
		ResponseVer:     ResponseVersion,
		SchemaVersion:   SchemaVersion,
		Order:           append([]Kind(nil), CanonicalKinds...),
		PriorityDefault: append([]Kind(nil), CanonicalKinds...),
		Strategies:      append([]Strategy(nil), Strategies...),
		Resources:       resourceDefs(),
		Features:        featureDefs(),
	}
}

func resourceDefs() []Resource {
	return []Resource{
		{
			Kind: KindScript, Index: 1, Name: "脚本资源", Title: "脚本 Script · portal-core.js",
			FailureLabel: "脚本桩加载失败，交互编排与动态数据能力集合不可用",
			Primary:      Stub{ID: "script-primary", Label: "portal-core.js（主脚本桩）", URI: "local://stub/script/portal-core.js", MediaType: "text/javascript", Local: true},
			Alternative:  Stub{ID: "script-alt", Label: "portal-core.lite.js（替代脚本桩）", URI: "local://stub/script/portal-core.lite.js", MediaType: "text/javascript", Local: true},
			Capabilities: []Capability{
				{ID: "cap-script-interact", Name: "交互编排能力", Description: "按钮动作、任务执行与编排流程驱动"},
				{ID: "cap-script-dynamic", Name: "动态数据能力", Description: "实时面板、定时刷新与状态更新"},
			},
			FeatureIDs: []string{"feat-quick-run", "feat-live-feed"},
		},
		{
			Kind: KindStyle, Index: 2, Name: "样式资源", Title: "样式 Style · portal-theme.css",
			FailureLabel: "样式桩加载失败，主题皮肤与响应式布局能力集合不可用",
			Primary:      Stub{ID: "style-primary", Label: "portal-theme.css（主样式桩）", URI: "local://stub/style/portal-theme.css", MediaType: "text/css", Local: true},
			Alternative:  Stub{ID: "style-alt", Label: "portal-theme-alt.css（替代样式桩）", URI: "local://stub/style/portal-theme-alt.css", MediaType: "text/css", Local: true},
			Capabilities: []Capability{
				{ID: "cap-style-theme", Name: "主题皮肤能力", Description: "主题色、圆角、阴影与视觉风格切换"},
				{ID: "cap-style-layout", Name: "布局栅格能力", Description: "响应式栅格、间距与排版结构"},
			},
			FeatureIDs: []string{"feat-theme-toggle", "feat-layout-grid"},
		},
		{
			Kind: KindFont, Index: 3, Name: "字体资源", Title: "字体 Font · portal-display 字体桩",
			FailureLabel: "字体桩加载失败，标题排版与图标字形能力集合不可用",
			Primary:      Stub{ID: "font-primary", Label: "portal-display.css（本地衬线标题字体桩）", URI: "local://stub/font/portal-display.css", MediaType: "text/css;font-family", Local: true},
			Alternative:  Stub{ID: "font-alt", Label: "portal-mono.css（本地等宽字体桩）", URI: "local://stub/font/portal-mono.css", MediaType: "text/css;font-family", Local: true},
			Capabilities: []Capability{
				{ID: "cap-font-display", Name: "标题排版能力", Description: "特色标题字族、字重与排版节奏"},
				{ID: "cap-font-icon", Name: "图标字形能力", Description: "图标徽章所用的本地字形族"},
			},
			FeatureIDs: []string{"feat-display-title", "feat-icon-badges"},
		},
		{
			Kind: KindImage, Index: 4, Name: "图片资源", Title: "图片 Image · portal-hero.svg",
			FailureLabel: "图片桩加载失败，主视觉与图集能力集合不可用",
			Primary:      Stub{ID: "image-primary", Label: "portal-hero.svg（主视觉图片桩）", URI: "local://stub/image/portal-hero.svg", MediaType: "image/svg+xml", Local: true},
			Alternative:  Stub{ID: "image-alt", Label: "portal-hero-alt.svg（替代主视觉桩）", URI: "local://stub/image/portal-hero-alt.svg", MediaType: "image/svg+xml", Local: true},
			Capabilities: []Capability{
				{ID: "cap-image-hero", Name: "主视觉图片能力", Description: "首屏主视觉与品牌图形渲染"},
				{ID: "cap-image-gallery", Name: "图集图片能力", Description: "图集缩略图与交互画廊"},
			},
			FeatureIDs: []string{"feat-hero", "feat-gallery"},
		},
	}
}

func featureDefs() []Feature {
	feats := []Feature{
		{ID: "feat-quick-run", Name: "一键运行入口", Kind: KindScript, CapabilityID: "cap-script-interact", EntrySelector: "[data-feature=\"feat-quick-run\"]", ReasonHint: "脚本资源失败后，交互编排能力缺失，入口禁用并说明原因"},
		{ID: "feat-live-feed", Name: "实时动态面板", Kind: KindScript, CapabilityID: "cap-script-dynamic", EntrySelector: "[data-feature=\"feat-live-feed\"]", ReasonHint: "脚本资源失败后，动态刷新能力缺失"},
		{ID: "feat-theme-toggle", Name: "主题切换入口", Kind: KindStyle, CapabilityID: "cap-style-theme", EntrySelector: "[data-feature=\"feat-theme-toggle\"]", ReasonHint: "样式资源失败后，主题皮肤能力缺失"},
		{ID: "feat-layout-grid", Name: "响应式栅格", Kind: KindStyle, CapabilityID: "cap-style-layout", EntrySelector: "[data-feature=\"feat-layout-grid\"]", ReasonHint: "样式资源失败后，布局栅格能力缺失"},
		{ID: "feat-display-title", Name: "特色标题排版", Kind: KindFont, CapabilityID: "cap-font-display", EntrySelector: "[data-feature=\"feat-display-title\"]", ReasonHint: "字体资源失败后，标题排版能力缺失"},
		{ID: "feat-icon-badges", Name: "图标徽章", Kind: KindFont, CapabilityID: "cap-font-icon", EntrySelector: "[data-feature=\"feat-icon-badges\"]", ReasonHint: "字体资源失败后，图标字形能力缺失"},
		{ID: "feat-hero", Name: "首屏主视觉", Kind: KindImage, CapabilityID: "cap-image-hero", EntrySelector: "[data-feature=\"feat-hero\"]", ReasonHint: "图片资源失败后，主视觉能力缺失"},
		{ID: "feat-gallery", Name: "图片图集", Kind: KindImage, CapabilityID: "cap-image-gallery", EntrySelector: "[data-feature=\"feat-gallery\"]", ReasonHint: "图片资源失败后，图集能力缺失"},
		// 复合功能依赖多个资源，失败优先级顺序会改变其裁决结果。
		{ID: "feat-dashboard", Name: "综合仪表盘", Kind: KindScript, CapabilityID: "cap-script-dynamic", Composite: true, DependsOn: []Kind{KindScript, KindStyle}, EntrySelector: "[data-feature=\"feat-dashboard\"]", ReasonHint: "依赖脚本与样式；按失败优先级中更靠前的资源路径裁决"},
		{ID: "feat-showcase", Name: "产品展示区", Kind: KindStyle, CapabilityID: "cap-style-theme", Composite: true, DependsOn: []Kind{KindStyle, KindFont, KindImage}, EntrySelector: "[data-feature=\"feat-showcase\"]", ReasonHint: "依赖样式、字体与图片；按失败优先级中更靠前的资源路径裁决"},
		{ID: "feat-interactive-gallery", Name: "交互图集", Kind: KindImage, CapabilityID: "cap-image-gallery", Composite: true, DependsOn: []Kind{KindScript, KindImage}, EntrySelector: "[data-feature=\"feat-interactive-gallery\"]", ReasonHint: "依赖脚本与图片；按失败优先级中更靠前的资源路径裁决"},
	}
	for i := range feats {
		if len(feats[i].DependsOn) == 0 {
			feats[i].DependsOn = []Kind{feats[i].Kind}
		}
	}
	return feats
}

func ResourceByKind(k Kind) (Resource, bool) {
	for _, r := range resourceDefs() {
		if r.Kind == k {
			return r, true
		}
	}
	return Resource{}, false
}

func FeatureByID(id string) (Feature, bool) {
	for _, f := range featureDefs() {
		if f.ID == id {
			return f, true
		}
	}
	return Feature{}, false
}
