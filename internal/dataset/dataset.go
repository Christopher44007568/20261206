// Package dataset 提供保存在本地、完全确定的可核对样例列表。
// 同一份数据在任意进程、任意请求下生成结果一致，便于屏幕阅读器摘要器
// 做可重复核对，并从根本上避免不同轮次混用旧结果。
package dataset

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// SampleVersion 是样例数据快照版本，随响应返回以便核对。
const SampleVersion = "aps-sample-2026-12-06"

// Record 是分页列表中的一条记录。
type Record struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Category  string `json:"category"`
	Owner     string `json:"owner"`
	Status    string `json:"status"`
	UpdatedAt string `json:"updatedAt"`
}

// Query 描述一次分页查询意图。
type Query struct {
	Page     int
	PageSize int
	Q        string
	Category string
}

var categories = []string{"研究报告", "运维工单", "资产台账", "团队联系人"}

var topics = []string{
	"边缘计算", "零信任访问", "数据血缘", "可访问性", "分页摘要",
	"屏幕阅读器", "磁盘持久化", "审计日志", "弱网重试", "焦点管理",
	"缓存一致性", "离线草稿", "语音播报", "键盘导航", "颜色对比度",
	"语义化标记", "aria-live", "防抖合并", "请求世代", "空状态设计",
}

var owners = []string{"林岚", "陈默", "周屿", "苏晴", "赵启", "何田田", "吴峥", "郑好"}

var statuses = []string{"已发布", "待审核", "已归档"}

// All 返回固定种子生成的 153 条样例记录。没有随机数、没有当前时间参与，
// 因此每次调用（包括重启服务）得到的内容逐字节一致。
func All() []Record {
	const count = 153
	records := make([]Record, 0, count)
	base := time.Date(2026, 11, 1, 9, 30, 0, 0, time.UTC)
	for i := 1; i <= count; i++ {
		category := categories[(i-1)%len(categories)]
		topic := topics[(i-1)%len(topics)]
		owner := owners[(i-1)%len(owners)]
		status := statuses[(i-1)%len(statuses)]
		offsetDays := (i * 7) % 28 // 0..27，确定性日期偏移
		updatedAt := base.AddDate(0, 0, offsetDays).Format("2006-01-02")
		records = append(records, Record{
			ID:        fmt.Sprintf("REC-%04d", i),
			Title:     titleFor(category, topic, i, owner),
			Category:  category,
			Owner:     owner,
			Status:    status,
			UpdatedAt: updatedAt,
		})
	}
	return records
}

func titleFor(category, topic string, index int, owner string) string {
	switch category {
	case "研究报告":
		return fmt.Sprintf("《%s研究报告（第%02d期）》", topic, index)
	case "运维工单":
		return fmt.Sprintf("%s故障处置工单 #%04d", topic, index)
	case "资产台账":
		return fmt.Sprintf("%s相关资产台账 #%04d", topic, index)
	default:
		return fmt.Sprintf("%s对接联系人 #%04d（负责人 %s）", topic, index, owner)
	}
}

// Filter 按关键词（匹配 ID/标题/分类/负责人/状态，大小写不敏感）与分类过滤，
// 结果保持 ID 升序。
func Filter(all []Record, q, category string) []Record {
	q = strings.ToLower(strings.TrimSpace(q))
	category = strings.TrimSpace(category)
	matches := make([]Record, 0, len(all))
	for _, record := range all {
		if category != "" && record.Category != category {
			continue
		}
		if q != "" {
			haystack := strings.ToLower(strings.Join(
				[]string{record.ID, record.Title, record.Category, record.Owner, record.Status}, " "))
			if !strings.Contains(haystack, q) {
				continue
			}
		}
		matches = append(matches, record)
	}
	return matches
}

// Paginate 对过滤结果做确定性分页，并把越界页码收敛到合法范围；
// 返回当前页条目、总页数与规范化后的页码/页大小。
func Paginate(matches []Record, page, pageSize int) ([]Record, int, int, int) {
	if pageSize <= 0 {
		pageSize = 10
	}
	if pageSize > 100 {
		pageSize = 100
	}
	if page < 1 {
		page = 1
	}
	total := len(matches)
	totalPages := 0
	if total > 0 {
		totalPages = (total + pageSize - 1) / pageSize
		if page > totalPages {
			page = totalPages
		}
	}
	start := (page - 1) * pageSize
	if start >= total {
		return []Record{}, totalPages, page, pageSize
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	return matches[start:end], totalPages, page, pageSize
}

// Fingerprint 计算整组过滤命中（不是当前页）的稳定 SHA-256 指纹，
// 供前端与测试核对“同一筛选条件返回的是同一批数据”。
func Fingerprint(matches []Record) string {
	payload, err := json.Marshal(matches)
	if err != nil {
		panic(err) // Record 全部为可序列化的基本类型
	}
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:])
}
