package splitter

import "strconv"

// FixedCase is a pinned scenario. The Go response service returns the same
// evaluated result for these cases on every call; the browser engine and the
// Node tests recompute them and diff against the checked-in golden document
// (test/fixtures/fixed-cases.golden.json) to localize any divergence.
type FixedCase struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	ChunkWeight int    `json:"chunkWeight"`
	WorkRounds  int    `json:"workRounds"`
	Input       Input  `json:"input"`
}

// EvaluatedCase is a fixed case with its deterministic chunk results.
type EvaluatedCase struct {
	FixedCase
	InputFingerprint string  `json:"inputFingerprint"`
	Chunks           []Chunk `json:"chunks"`
}

// GoldenDoc is the cross-language contract written by cmd/golden.
type GoldenDoc struct {
	Algo  string          `json:"algo"`
	Cases []EvaluatedCase `json:"cases"`
}

// FixedCases returns the immutable pinned scenarios. IDs and contents are part
// of the parity contract; do not edit values without regenerating the golden.
func FixedCases() []FixedCase {
	return []FixedCase{
		{
			ID:          "alpha",
			Title:       "小型固定用例：跨块余数与一次瞬时失败",
			ChunkWeight: 4,
			WorkRounds:  64,
			Input: Input{
				Version: 1,
				CaseID:  "alpha",
				Units: []UnitInput{
					{ID: "u-001", Title: "年度报表拆分", Weight: 10},
					{ID: "u-002", Title: "索引重建", Weight: 4},
					{ID: "u-003", Title: "图片批次转码", Weight: 7},
					{ID: "u-flaky", Title: "导出任务（首次失败演示）", Weight: 5, Fault: "transient-once"},
				},
			},
		},
		{
			ID:          "beta",
			Title:       "中型固定用例：12 条记录、24 权重块",
			ChunkWeight: 24,
			WorkRounds:  128,
			Input: Input{
				Version: 2,
				CaseID:  "beta",
				Units: []UnitInput{
					{ID: "b-01", Title: "客户档案", Weight: 48},
					{ID: "b-02", Title: "订单明细", Weight: 96},
					{ID: "b-03", Title: "库存快照", Weight: 23},
					{ID: "b-04", Title: "物流轨迹", Weight: 120},
					{ID: "b-05", Title: "账单汇总", Weight: 77},
					{ID: "b-06", Title: "评论清洗", Weight: 31},
					{ID: "b-07", Title: "搜索索引", Weight: 144},
					{ID: "b-08", Title: "标签计算", Weight: 52},
					{ID: "b-09", Title: "通知投递", Weight: 18},
					{ID: "b-10", Title: "风控评分", Weight: 200},
					{ID: "b-11", Title: "日志归档", Weight: 64},
					{ID: "b-12", Title: "对账文件", Weight: 11},
				},
			},
		},
		{
			ID:          "gamma",
			Title:       "大型固定用例：40 条长任务、60 权重块",
			ChunkWeight: 60,
			WorkRounds:  256,
			Input:       Input{Version: 1, CaseID: "gamma", Units: gammaUnits()},
		},
	}
}

// gammaUnits builds the large pinned dataset with pure integer arithmetic so
// the browser can reproduce the identical input without a PRNG.
func gammaUnits() []UnitInput {
	units := make([]UnitInput, 0, 40)
	for i := 1; i <= 40; i++ {
		weight := 60 + (i%7)*40 + ((i * 17) % 53)
		u := UnitInput{ID: fmtID("g", i), Title: "长任务 #" + itoa(i), Weight: weight}
		if i == 13 || i == 27 {
			u.Fault = "transient-once"
		}
		units = append(units, u)
	}
	return units
}

// DefaultInput is the large local batch shown by the UI on first load. It uses
// the same deterministic formula in web/js/digest.js (defaultInput).
func DefaultInput() Input {
	units := make([]UnitInput, 0, 360)
	for i := 1; i <= 360; i++ {
		weight := 40 + (i%9)*30 + ((i * 23) % 71)
		u := UnitInput{ID: fmtID("t", i), Title: "本地计算任务 #" + itoa(i), Weight: weight}
		if i == 17 || i == 142 || i == 301 {
			u.Fault = "transient-once"
		}
		units = append(units, u)
	}
	return Input{Version: 1, CaseID: "default", Units: units}
}

// EvaluateCase plans and computes every chunk of a fixed case.
func EvaluateCase(c FixedCase) EvaluatedCase {
	chunks := PlanInput(c.Input, c.ChunkWeight)
	for i := range chunks {
		chunks[i] = ComputeChunk(c.Input, chunks[i], c.WorkRounds)
	}
	return EvaluatedCase{
		FixedCase:        c,
		InputFingerprint: InputFingerprint(c.Input),
		Chunks:           chunks,
	}
}

// GoldenDocument evaluates all fixed cases.
func GoldenDocument() GoldenDoc {
	cases := FixedCases()
	doc := GoldenDoc{Algo: AlgoTag, Cases: make([]EvaluatedCase, 0, len(cases))}
	for _, c := range cases {
		doc.Cases = append(doc.Cases, EvaluateCase(c))
	}
	return doc
}

func fmtID(prefix string, i int) string {
	if i < 10 {
		return prefix + "-00" + itoa(i)
	}
	if i < 100 {
		return prefix + "-0" + itoa(i)
	}
	return prefix + "-" + itoa(i)
}

func itoa(i int) string { return strconv.Itoa(i) }
