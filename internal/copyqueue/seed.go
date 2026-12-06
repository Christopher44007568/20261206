package copyqueue

import (
	"strings"
	"time"
)

func timePtr(value time.Time) *time.Time { return &value }

func seedResource(
	id, pageID, path, title, selector, text string,
	visitOrder, elementOrder int,
	visibleRatio float64, visibleArea, importance int,
	deadline *time.Time, revision int,
) PageResource {
	normalized := NormalizeText(text)
	return PageResource{
		ID:             id,
		PageID:         pageID,
		PagePath:       path,
		PageTitle:      title,
		Selector:       selector,
		SourceLanguage: DefaultSourceLanguage,
		Text:           text,
		NormalizedText: normalized,
		ContentHash:    ContentHash(normalized),
		Revision:       revision,
		VisitOrder:     visitOrder,
		ElementOrder:   elementOrder,
		VisibleRatio:   visibleRatio,
		VisibleAreaPx:  visibleArea,
		Importance:     importance,
		Deadline:       deadline,
	}
}

// DefaultResources is the read-only local page corpus. The repeated CTA text is
// deliberately present on home and pricing so aggregation/conflict behavior is
// visible without external services.
func DefaultResources(now time.Time) []PageResource {
	return []PageResource{
		seedResource(
			"res-home-cta", "page-home", "/", "云雀协作首页",
			"header.site-nav a.cta-button", "开始免费试用",
			1, 12, 1, 12600, 95, timePtr(now.Add(2*time.Hour)), 3,
		),
		seedResource(
			"res-home-hero-title", "page-home", "/", "云雀协作首页",
			"main section.hero h1", "让团队的翻译优先级一目了然",
			2, 21, 1, 43800, 100, timePtr(now.Add(6*time.Hour)), 3,
		),
		seedResource(
			"res-home-hero-subtitle", "page-home", "/", "云雀协作首页",
			"main section.hero p.lead", "按页面访问顺序、可见区域、内容重要度和到期时间排列待翻译文本",
			3, 22, 0.92, 19200, 88, timePtr(now.Add(2*24*time.Hour)), 3,
		),
		seedResource(
			"res-home-queue-rule", "page-home", "/", "云雀协作首页",
			"section.queue-rules h2", "人工锁定或延后只改变队列顺序",
			4, 41, 0.64, 25600, 82, timePtr(now.Add(5*24*time.Hour)), 2,
		),
		seedResource(
			"res-pricing-cta", "page-pricing", "/pricing", "定价方案",
			"header.site-nav a.cta-button", "开始免费试用",
			5, 12, 0.98, 11800, 90, timePtr(now.Add(2*24*time.Hour)), 4,
		),
		seedResource(
			"res-pricing-team-plan", "page-pricing", "/pricing", "定价方案",
			"section.plans article.team h3", "团队版",
			6, 73, 0.88, 9400, 76, timePtr(now.Add(7*24*time.Hour)), 4,
		),
		seedResource(
			"res-pricing-faq-export", "page-pricing", "/pricing", "定价方案",
			"section.faq details:nth-child(2) p", "年度套餐支持随时导出全部翻译资源",
			7, 118, 0.31, 6200, 58, timePtr(now.Add(3*24*time.Hour)), 1,
		),
		seedResource(
			"res-docs-quickstart-title", "page-docs-quickstart", "/docs/quickstart", "快速开始",
			"article.doc-page h1", "十分钟接入本地化文案优先级队列",
			8, 8, 0.72, 31200, 91, timePtr(now.Add(-26*time.Hour)), 5,
		),
		seedResource(
			"res-docs-clear-note", "page-docs-quickstart", "/docs/quickstart", "快速开始",
			"article.doc-page aside.callout p", "清空队列不会删除任何页面原资源",
			9, 36, 0.42, 8600, 70, timePtr(now.Add(3*24*time.Hour)), 5,
		),
		seedResource(
			"res-docs-history-note", "page-docs-quickstart", "/docs/quickstart", "快速开始",
			"article.doc-page div.history-tip p", "查看历史版本时，正在进行的队列操作不会被打断",
			10, 54, 0.55, 10800, 66, timePtr(now.Add(9*24*time.Hour)), 2,
		),
	}
}

func sourceFromResource(resource PageResource, observedAt time.Time) Source {
	return Source{
		ID:             "src-" + resource.ID,
		ResourceID:     resource.ID,
		PageID:         resource.PageID,
		PagePath:       resource.PagePath,
		PageTitle:      resource.PageTitle,
		Selector:       resource.Selector,
		SourceLanguage: resource.SourceLanguage,
		Text:           resource.Text,
		NormalizedText: resource.NormalizedText,
		ContentHash:    resource.ContentHash,
		PageRevision:   resource.Revision,
		VisitOrder:     resource.VisitOrder,
		ElementOrder:   resource.ElementOrder,
		VisibleRatio:   resource.VisibleRatio,
		VisibleAreaPx:  resource.VisibleAreaPx,
		Importance:     resource.Importance,
		Deadline:       resource.Deadline,
		ObservedAt:     observedAt,
	}
}

func taskIDForResource(resourceID string) string {
	switch resourceID {
	case "res-home-hero-title":
		return "TR-HERO-01"
	case "res-docs-quickstart-title":
		return "TR-DOCS-QS-01"
	case "res-home-cta", "res-pricing-cta":
		return "TR-CTA-01"
	default:
		return "TR-" + strings.ToUpper(strings.ReplaceAll(resourceID, "res-", ""))
	}
}
