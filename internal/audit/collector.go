package audit

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

// Clock 返回当前时间，测试中可注入固定时钟以保证结果可重放。
type Clock func() time.Time

// Collector 负责从 Store 采集审计结果，并对重复投递的结果去重。
type Collector struct {
	store *Store
	clock Clock

	mu        sync.Mutex
	byFinger  map[string]*Report // 每个指纹只保留一份结果
	reportSeq int
}

// NewCollector 创建采集器。clock 为 nil 时使用系统时间。
func NewCollector(store *Store, clock Clock) *Collector {
	if clock == nil {
		clock = time.Now
	}
	return &Collector{
		store:    store,
		clock:    clock,
		byFinger: make(map[string]*Report),
	}
}

// Collect 重新采集当前工作区状态，绝不沿用旧快照。
// 若来源集合与已有结果相同（指纹一致），返回已保留的那份结果并标记 Duplicate。
func (c *Collector) Collect() Report {
	sources := c.store.Snapshot()
	fp := fingerprint(sources)

	c.mu.Lock()
	defer c.mu.Unlock()
	if existing, ok := c.byFinger[fp]; ok {
		dup := *existing
		dup.Duplicate = true
		return dup
	}
	c.reportSeq++
	report := &Report{
		ID:          fmt.Sprintf("audit-%06d", c.reportSeq),
		Fingerprint: fp,
		CollectedAt: c.clock().UTC(),
		Sources:     sources,
	}
	c.byFinger[fp] = report
	return *report
}

// Impact 返回清理指定来源会影响的页面，供用户清理前确认。
func (c *Collector) Impact(id string) ([]string, bool) {
	src, ok := c.store.Get(id)
	if !ok {
		return nil, false
	}
	return src.Pages, true
}

// Clean 执行清理，结果中始终包含受影响页面。
func (c *Collector) Clean(id string) (CleanResult, bool) {
	return c.store.Clean(id)
}

// fingerprint 对来源集合计算稳定指纹：对象或条件变化后指纹随之变化，
// 重复投递相同数据时指纹一致，只保留一份结果。
func fingerprint(sources []Source) string {
	parts := make([]string, 0, len(sources))
	for _, s := range sources {
		pages := append([]string(nil), s.Pages...)
		sort.Strings(pages)
		parts = append(parts, fmt.Sprintf("%s|%s|%t|%d|%t|%s|%s",
			s.ID, s.Kind, s.Shared, s.Refs, s.Released, s.Status, strings.Join(pages, ",")))
	}
	sort.Strings(parts)
	sum := sha256.Sum256([]byte(strings.Join(parts, "\n")))
	return hex.EncodeToString(sum[:8])
}
