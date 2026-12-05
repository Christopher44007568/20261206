package main

import (
	"fmt"
	"time"

	"formdraft"
)

func main() {
	base := time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)

	factory := formdraft.NewDifferFactory()
	differA := factory.NewInstance()
	differB := factory.NewInstance()
	fmt.Printf("并发请求拿到不同差异器实例:\n  %s\n  %s\n\n", differA.InstanceID(), differB.InstanceID())

	current := formdraft.Draft{
		Version: "current-v3",
		Fields: []formdraft.Field{
			{ID: "f1", Name: "城市", Value: "北京", Source: "laptop", SourceTime: base.Add(1 * time.Minute), Sync: formdraft.SyncSynced},
			{ID: "f2", Name: "备注", Value: "保持", Source: "laptop", SourceTime: base.Add(2 * time.Minute), Sync: formdraft.SyncSynced},
			{ID: "f4", Name: "已删字段", Value: "旧值", Source: "laptop", SourceTime: base.Add(3 * time.Minute), Sync: formdraft.SyncSynced},
		},
		Tombstones: []formdraft.Tombstone{
			{FieldID: "f5", FieldName: "本地已删", DeletedAt: base, Source: "laptop", SourceTime: base},
		},
	}
	other := formdraft.Draft{
		Version: "phone-v7",
		Fields: []formdraft.Field{
			{ID: "f1", Name: "城市", Value: "上海", Source: "phone", SourceTime: base.Add(10 * time.Minute), Sync: formdraft.SyncPendingReview},
			{ID: "f2", Name: "备注", Value: "保持", Source: "phone", SourceTime: base.Add(11 * time.Minute)},
			{ID: "f3", Name: "新增字段", Value: "新值", Source: "phone", SourceTime: base.Add(12 * time.Minute)},
			{ID: "f5", Name: "本地已删", Value: "试图复活", Source: "phone", SourceTime: base.Add(13 * time.Minute)},
		},
		Tombstones: []formdraft.Tombstone{
			{FieldID: "f4", FieldName: "已删字段", DeletedAt: base.Add(20 * time.Minute), Source: "phone", SourceTime: base.Add(20 * time.Minute)},
		},
	}

	report := differA.Compare(current, other)
	fmt.Println("按稳定字段 ID 对齐的差异:")
	for _, row := range report.Rows {
		printRow(row)
	}
	fmt.Printf("\n报告校验和: %s\n", report.Checksum)

	session := formdraft.StartSession(differB, current, other, formdraft.ViewState{
		FocusedFieldID: "f2", ScrollX: 10, ScrollY: 240,
	})

	session.Filter(formdraft.ChangeUnchanged)
	fmt.Printf("\n过滤掉 unchanged 后可见行数: %d（报告仍为 %d 行）\n",
		len(session.VisibleRows()), len(session.Report().Rows))
	session.ClearFilter()

	copyResult := session.CopySelected(nil)
	fmt.Printf("\n选择性复制非冲突内容:\n  已复制: %v\n  拒绝: %v\n",
		copyResult.CopiedIDs, copyResult.Rejected)
	fmt.Printf("  待恢复区: %d 项\n", len(session.Recovery()))

	cancelled, view := session.Cancel()
	fmt.Printf("\n取消比较后草稿版本仍为 %s，焦点=%s 滚动=(%d,%d)\n",
		cancelled.Version, view.FocusedFieldID, view.ScrollX, view.ScrollY)

	store := formdraft.NewCheckpointStore()
	cp := store.Save("editing-before", current)
	_, summary, _ := store.Rollback(cp.ID)
	fmt.Printf("\n回退检查点 %s 的同步统计: synced=%d pendingReview=%d 全量已同步=%v\n",
		cp.ID, summary.Synced, summary.PendingReview, summary.IsFullySynced())

	fmt.Println("\n差异器审计记录:")
	for _, rec := range differA.Audit() {
		fmt.Printf("  %s base=%s other=%s report=%s\n",
			rec.RequestID, rec.BaseVersion, rec.OtherVersion, rec.ReportChecksum)
	}
}

func printRow(row formdraft.FieldDiff) {
	cur, oth := "<无>", "<无>"
	if row.Current != nil {
		cur = fmt.Sprintf("%s @ %s", row.Current.Value, row.Current.SourceTime.Format(time.RFC3339))
	}
	if row.Other != nil {
		oth = fmt.Sprintf("%s @ %s", row.Other.Value, row.Other.SourceTime.Format(time.RFC3339))
	}
	flags := ""
	if row.Conflict {
		flags += " [冲突-禁止复制]"
	}
	if row.DeletedExternally {
		flags += " [外部删除-待恢复区]"
	}
	if row.NameCollides {
		flags += " [同名不同ID-不合并]"
	}
	if row.Copiable {
		flags += " [可复制非冲突]"
	}
	fmt.Printf("  %-12s %-8s 当前=%-28s 对端=%-28s%s\n",
		row.FieldID, row.Change, cur, oth, flags)
}
