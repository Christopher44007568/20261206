package snapshot

import "time"

func (s *Store) seedRecords() {
	now := s.now()
	deletedAt := now.Add(-24 * time.Hour)
	records := []Record{
		{ID: "REC-1001", Title: "林岚 · 企业客户", PageID: "page-1", PageName: "第一页 · 客户列表", Tag: "VIP", Status: StatusActive, Version: 3},
		{ID: "REC-1002", Title: "周舟 · 个人客户", PageID: "page-1", PageName: "第一页 · 客户列表", Tag: "个人", Status: StatusActive, Version: 1},
		{ID: "REC-1003", Title: "陈默 · 重复联系人", PageID: "page-1", PageName: "第一页 · 客户列表", Tag: "风险", Status: StatusActive, Version: 2},
		{ID: "REC-1004", Title: "赵青 · 续约客户", PageID: "page-1", PageName: "第一页 · 客户列表", Tag: "VIP", Status: StatusActive, Version: 4},
		{ID: "REC-2001", Title: "孙宁 · 年度订单", PageID: "page-2", PageName: "第二页 · 订单列表", Tag: "企业", Status: StatusActive, Version: 2},
		{ID: "REC-2002", Title: "李可 · 零散订单", PageID: "page-2", PageName: "第二页 · 订单列表", Tag: "个人", Status: StatusActive, Version: 1},
		{ID: "REC-2003", Title: "王启 · 优先交付", PageID: "page-2", PageName: "第二页 · 订单列表", Tag: "优先", Status: StatusActive, Version: 5},
		{ID: "REC-2004", Title: "吴桐 · 归档订单", PageID: "page-2", PageName: "第二页 · 订单列表", Tag: "归档", Status: StatusActive, Version: 6},
		{ID: "REC-3001", Title: "郑一 · 跨页批量任务", PageID: "page-3", PageName: "跨页专区 · 批量任务", Tag: "跨页", Status: StatusActive, Version: 1},
		{ID: "REC-3002", Title: "冯二 · 跨页核对任务", PageID: "page-3", PageName: "跨页专区 · 批量任务", Tag: "跨页", Status: StatusActive, Version: 1},
		{ID: "REC-3003", Title: "褚三 · 跨页补录任务", PageID: "page-3", PageName: "跨页专区 · 批量任务", Tag: "跨页", Status: StatusActive, Version: 2},
		{ID: "REC-3004", Title: "卫四 · 快照外保留项", PageID: "page-3", PageName: "跨页专区 · 批量任务", Tag: "跨页", Status: StatusActive, Version: 1},
		{ID: "REC-9001", Title: "高源 · 已删除旧客户", PageID: "page-1", PageName: "第一页 · 客户列表", Tag: "旧数据", Status: StatusDeleted, Deleted: true, DeletedAt: &deletedAt, Version: 9},
	}
	for _, record := range records {
		s.records[record.ID] = record
	}
}

func (s *Store) seedCurrentState() {
	now := s.now()
	s.state = State{
		Revision: 1,
		Selection: []SelectionEntry{
			{RecordID: "REC-1001", PageID: "page-1", Source: "page-tab:page-1", SelectedAt: now},
			{RecordID: "REC-1002", PageID: "page-1", Source: "page-tab:page-1", SelectedAt: now},
			{RecordID: "REC-2001", PageID: "page-2", Source: "page-tab:page-2", SelectedAt: now},
			{RecordID: "REC-3001", PageID: "page-3", Source: "cross-page:initial", SelectedAt: now},
			{RecordID: "REC-3004", PageID: "page-3", Source: "manual:outside-snapshot", SelectedAt: now},
		},
		Exclusions: []Exclusion{
			{RecordID: "REC-1003", Reason: "重复联系人，不进入本次选择", Source: "manual:exclude", PageID: "page-1", CreatedAt: now},
		},
		Filter: Filter{
			Source:    "filter-bar:initial",
			UpdatedAt: now,
			Conditions: []FilterCondition{
				{Key: "query", Value: "", Source: "filter-bar:query"},
				{Key: "tag", Value: "", Source: "filter-bar:tag"},
				{Key: "pageId", Value: "", Source: "page-tabs:all"},
			},
		},
		InvalidRecords: []InvalidRecord{},
		UpdatedAt:      now,
	}
}

func demoFilterA(now time.Time) Filter {
	return Filter{
		Source:    "page-1:vip-filter",
		UpdatedAt: now,
		Conditions: []FilterCondition{
			{Key: "query", Value: "", Source: "filter-bar:query"},
			{Key: "tag", Value: "VIP", Source: "page-1:vip-chip"},
			{Key: "pageId", Value: "page-1", Source: "page-tabs:page-1"},
		},
	}
}

func demoFilterB(now time.Time) Filter {
	return Filter{
		Source:    "cross-page:restore-snapshot-b",
		UpdatedAt: now,
		Conditions: []FilterCondition{
			{Key: "query", Value: "跨页", Source: "cross-page:keyword"},
			{Key: "tag", Value: "跨页", Source: "cross-page:tag-chip"},
			{Key: "pageId", Value: "", Source: "page-tabs:all"},
		},
	}
}
