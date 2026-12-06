package dataset

import "testing"

func TestAllIsDeterministicAndSeeded(t *testing.T) {
	first := All()
	second := All()
	if len(first) != 153 {
		t.Fatalf("样例记录数 = %d, 期望 153", len(first))
	}
	if len(second) != len(first) {
		t.Fatalf("两次生成数量不一致: %d vs %d", len(second), len(first))
	}
	for i := range first {
		if first[i] != second[i] {
			t.Fatalf("第 %d 条记录不确定: %+v vs %+v", i, first[i], second[i])
		}
	}
	got := first[0]
	want := Record{
		ID:        "REC-0001",
		Title:     "《边缘计算研究报告（第01期）》",
		Category:  "研究报告",
		Owner:     "林岚",
		Status:    "已发布",
		UpdatedAt: "2026-11-08",
	}
	if got != want {
		t.Fatalf("首条样例 = %+v, 期望 %+v", got, want)
	}
	if first[152].ID != "REC-0153" {
		t.Fatalf("末条 ID = %q, 期望 REC-0153", first[152].ID)
	}
}

func TestFilterCountsAreReproducible(t *testing.T) {
	all := All()

	byID := Filter(all, "REC-0001", "")
	if len(byID) != 1 || byID[0].ID != "REC-0001" {
		t.Fatalf("按 ID 过滤结果异常: %+v", byID)
	}

	accessibility := Filter(all, "可访问性", "")
	if len(accessibility) != 8 {
		t.Fatalf("关键词“可访问性”命中 = %d, 期望 8", len(accessibility))
	}
	for _, r := range accessibility {
		if r.ID == "REC-0004" && r.Category != "团队联系人" {
			t.Fatalf("REC-0004 分类异常: %q", r.Category)
		}
	}

	reports := Filter(all, "", "研究报告")
	if len(reports) != 39 {
		t.Fatalf("分类“研究报告”命中 = %d, 期望 39", len(reports))
	}

	empty := Filter(all, "不存在的关键词ZZZ", "")
	if len(empty) != 0 {
		t.Fatalf("不存在关键词应命中 0 条, 实际 %d", len(empty))
	}

	combined := Filter(all, "工单", "运维工单")
	for _, r := range combined {
		if r.Category != "运维工单" {
			t.Fatalf("组合过滤混入其他分类: %+v", r)
		}
	}
	if len(combined) == 0 {
		t.Fatal("“工单 + 运维工单”组合过滤不应为空")
	}
}

func TestPaginateBoundaries(t *testing.T) {
	matches := Filter(All(), "", "")

	page1, totalPages, page, size := Paginate(matches, 1, 10)
	if len(page1) != 10 || totalPages != 16 || page != 1 || size != 10 {
		t.Fatalf("第 1 页分页异常: len=%d totalPages=%d page=%d size=%d", len(page1), totalPages, page, size)
	}
	if page1[0].ID != "REC-0001" {
		t.Fatalf("第 1 页首条 = %s", page1[0].ID)
	}

	last, _, page, _ := Paginate(matches, 16, 10)
	if len(last) != 3 || page != 16 || last[0].ID != "REC-0151" {
		t.Fatalf("末页异常: len=%d page=%d first=%s", len(last), page, last[0].ID)
	}

	big, totalPages, _, size := Paginate(matches, 1, 50)
	if len(big) != 50 || totalPages != 4 || size != 50 {
		t.Fatalf("pageSize=50 分页异常: len=%d totalPages=%d size=%d", len(big), totalPages, size)
	}

	clamped, _, page, _ := Paginate(matches, 99, 10)
	if page != 16 || len(clamped) != 3 {
		t.Fatalf("越界页码应收敛到末页: page=%d len=%d", page, len(clamped))
	}

	none, totalPages, page, size := Paginate([]Record{}, 2, 10)
	if len(none) != 0 || totalPages != 0 || page != 2 || size != 10 {
		t.Fatalf("空结果分页异常: items=%d totalPages=%d page=%d size=%d", len(none), totalPages, page, size)
	}
}

func TestFingerprintStableForSameFilter(t *testing.T) {
	all := All()
	first := Fingerprint(Filter(all, "可访问性", ""))
	second := Fingerprint(Filter(All(), "可访问性", ""))
	if first != second || len(first) != 64 {
		t.Fatalf("指纹不稳定或长度异常: %q vs %q", first, second)
	}
	other := Fingerprint(Filter(all, "分页摘要", ""))
	if first == other {
		t.Fatal("不同筛选条件的指纹不应相同")
	}
}
