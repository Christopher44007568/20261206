package audit

import (
	"sort"
	"sync"
)

// Store 保存当前工作区的全部状态来源，是审计采集的唯一事实来源。
type Store struct {
	mu      sync.Mutex
	sources map[string]*Source
}

// NewStore 返回一个空 Store。
func NewStore() *Store {
	return &Store{sources: make(map[string]*Source)}
}

// Upsert 写入或替换一个状态来源。相同 ID 重复投递时只保留一份。
func (s *Store) Upsert(src Source) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := src
	cp.Pages = append([]string(nil), src.Pages...)
	s.sources[src.ID] = &cp
}

// Snapshot 返回当前全部来源的副本，按 ID 排序保证输出稳定。
func (s *Store) Snapshot() []Source {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Source, 0, len(s.sources))
	for _, src := range s.sources {
		out = append(out, *src)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// Get 返回指定来源的副本。
func (s *Store) Get(id string) (Source, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	src, ok := s.sources[id]
	if !ok {
		return Source{}, false
	}
	return *src, true
}

// Clean 清理指定来源，返回清理结果。
// 规则：
//   - 共享状态仅由最后一个引用释放，其余情况只递减引用计数；
//   - 正在执行的后台任务不被强制终止，而是进入等待状态。
func (s *Store) Clean(id string) (CleanResult, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	src, ok := s.sources[id]
	if !ok {
		return CleanResult{}, false
	}
	res := CleanResult{
		SourceID:      id,
		AffectedPages: append([]string(nil), src.Pages...),
	}
	if src.Kind == KindTask && src.Status == TaskRunning {
		src.Status = TaskWaiting
		res.TaskWaiting = true
		res.RefsLeft = src.Refs
		res.Message = "任务正在执行，已转入等待，结束后自动释放"
		return res, true
	}
	if src.Shared && src.Refs > 1 {
		src.Refs--
		res.RefsLeft = src.Refs
		res.Message = "共享状态仍有引用，仅递减计数，由最后引用释放"
		return res, true
	}
	src.Released = true
	src.Refs = 0
	delete(s.sources, id)
	res.Released = true
	res.Message = "状态已释放"
	return res, true
}

// SeedDemo 写入一组确定性的演示数据，保证接口桩输出可稳定重放。
func SeedDemo(s *Store) {
	s.Upsert(Source{ID: "route:current", Kind: KindRoute, Name: "当前路由",
		Detail: "/workspace/projects/alpha/editor", Pages: []string{"/workspace/projects/alpha/editor"}, Refs: 1})
	s.Upsert(Source{ID: "route:history", Kind: KindRoute, Name: "历史路由栈",
		Detail: "3 条未回放的导航记录", Pages: []string{"/workspace/projects/alpha", "/workspace/settings"}, Refs: 1})
	s.Upsert(Source{ID: "draft:issue-42", Kind: KindDraft, Name: "未提交表单：Issue #42",
		Detail: "标题与描述已修改，未保存", Pages: []string{"/workspace/projects/alpha/issues/42"}, Refs: 1})
	s.Upsert(Source{ID: "draft:settings", Kind: KindDraft, Name: "未提交表单：偏好设置",
		Detail: "主题与通知开关被修改", Pages: []string{"/workspace/settings"}, Refs: 1})
	s.Upsert(Source{ID: "lock:editor-tab", Kind: KindLock, Name: "跨标签页锁：编辑器",
		Detail: "由 2 个标签页共同持有", Pages: []string{"/workspace/projects/alpha/editor"}, Refs: 2, Shared: true})
	s.Upsert(Source{ID: "lock:sync", Kind: KindLock, Name: "跨标签页锁：数据同步",
		Detail: "由同步标签页独占", Pages: []string{"/workspace/projects/alpha"}, Refs: 1, Shared: true})
	s.Upsert(Source{ID: "cache:api-v3", Kind: KindCache, Name: "缓存版本：api/v3",
		Detail: "与当前构建 v4 不一致", Pages: []string{"/workspace/projects/alpha", "/workspace/projects/alpha/editor"}, Refs: 1})
	s.Upsert(Source{ID: "cache:assets", Kind: KindCache, Name: "缓存版本：静态资源",
		Detail: "被 3 个页面共享引用", Pages: []string{"/workspace/projects/alpha", "/workspace/settings", "/workspace/projects/alpha/issues/42"}, Refs: 3, Shared: true})
	s.Upsert(Source{ID: "task:reindex", Kind: KindTask, Name: "后台任务：重建索引",
		Detail: "正在执行，进度 62%", Pages: []string{"/workspace/projects/alpha"}, Refs: 1, Status: TaskRunning})
	s.Upsert(Source{ID: "task:export", Kind: KindTask, Name: "后台任务：导出报表",
		Detail: "排队中", Pages: []string{"/workspace/reports"}, Refs: 1, Status: TaskIdle})
}
