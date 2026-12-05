package review

// Filter 描述一次审阅筛选的条件。零值字段表示该维度不限制。
type Filter struct {
	Statuses []string `json:"statuses,omitempty"`
	Reviewer string   `json:"reviewer,omitempty"`
	Keyword  string   `json:"keyword,omitempty"`
	MinScore *float64 `json:"minScore,omitempty"`
}

// Equals 判断两组筛选条件是否等价（与切片顺序无关）。
func (f Filter) Equals(other Filter) bool {
	if f.Reviewer != other.Reviewer || f.Keyword != other.Keyword {
		return false
	}
	if !sameStringSet(f.Statuses, other.Statuses) {
		return false
	}
	return sameFloatPtr(f.MinScore, other.MinScore)
}

// Diff 返回从 old 变为 f 的可读变更说明，供操作块解释使用。
func (f Filter) Diff(old Filter) []string {
	changes := make([]string, 0, 4)
	if !sameStringSet(old.Statuses, f.Statuses) {
		changes = append(changes, "状态: "+joinOrAny(old.Statuses)+" → "+joinOrAny(f.Statuses))
	}
	if old.Reviewer != f.Reviewer {
		changes = append(changes, "审阅人: "+blankOrAny(old.Reviewer)+" → "+blankOrAny(f.Reviewer))
	}
	if old.Keyword != f.Keyword {
		changes = append(changes, "关键词: "+blankOrAny(old.Keyword)+" → "+blankOrAny(f.Keyword))
	}
	if !sameFloatPtr(old.MinScore, f.MinScore) {
		changes = append(changes, "最低分: "+floatOrAny(old.MinScore)+" → "+floatOrAny(f.MinScore))
	}
	return changes
}

// ReviewItem 是被审阅的文档条目。
type ReviewItem struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Status   string  `json:"status"`
	Reviewer string  `json:"reviewer"`
	Score    float64 `json:"score"`
}

// ResultSummary 记录一次筛选结果的可核对摘要。
type ResultSummary struct {
	MatchedCount int      `json:"matchedCount"`
	TotalCount   int      `json:"totalCount"`
	MatchedIDs   []string `json:"matchedIds"`
	// Hash 基于 文档版本+条件+命中ID 计算，用于核对结果归属。
	Hash string `json:"hash"`
}

// Block 是时间线上的一个可解释操作块，合并了 coalesce 窗口内的连续修改。
type Block struct {
	ID          string        `json:"id"`
	DocID       string        `json:"docId"`
	Seq         int           `json:"seq"`
	Summary     string        `json:"summary"`
	Changes     []string      `json:"changes"`
	Filter      Filter        `json:"filter"`
	Result      ResultSummary `json:"result"`
	DocVersion  int64         `json:"docVersion"`
	TaskID      string        `json:"taskId,omitempty"`
	CreatedAtMs int64         `json:"createdAtMs"`
	UpdatedAtMs int64         `json:"updatedAtMs"`
}

// StagingTask 是审阅筛环节的暂存记录，带任务身份，可在筛选变化后续作。
type StagingTask struct {
	ID          string   `json:"id"`
	DocID       string   `json:"docId"`
	Stage       string   `json:"stage"`
	Filter      Filter   `json:"filter"`
	Selection   []string `json:"selection"`
	DocVersion  int64    `json:"docVersion"`
	CreatedAtMs int64    `json:"createdAtMs"`
	UpdatedAtMs int64    `json:"updatedAtMs"`
	ResumedFrom string   `json:"resumedFrom,omitempty"`
}
