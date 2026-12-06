package main

// scenarioList 是允许切换的联调场景；切换场景会重置到对应种子与故障配置。
var scenarioList = []Scenario{
	{
		Key:         "standard",
		Name:        "标准全流程",
		Description: "全部校验通过，原子提交成功，生成唯一批次。",
		DemoPreset:  "all-valid",
	},
	{
		Key:         "partial-failure",
		Name:        "部分失败修正",
		Description: "演示赋值含非法枚举、停用负责人与超长备注；仅失败项保留待修正，修正后继续原事务。",
		DemoPreset:  "mixed",
	},
	{
		Key:         "commit-rollback",
		Name:        "提交故障回滚",
		Description: "首次提交在事务内注入存储故障，整批回滚不留部分结果；故障一次性，重试同一事务即可成功。",
		Faults:      FaultConfig{CommitFailOnce: true},
		DemoPreset:  "all-valid",
	},
	{
		Key:         "version-conflict",
		Name:        "版本冲突",
		Description: "提交前目标记录被并发改动（版本递增），乐观锁核对失败并整体回滚；刷新版本后继续原事务。",
		Faults:      FaultConfig{VersionBumpOnCommit: "CUST-1003"},
		DemoPreset:  "all-valid",
	},
	{
		Key:         "legacy-replay",
		Name:        "旧数据导入重放",
		Description: "导入/重放批量环节旧数据：重跑前生成新任务号并逐条核对记录版本。",
		DemoPreset:  "legacy",
	},
}

func scenarioByKey(key string) (Scenario, bool) {
	for _, s := range scenarioList {
		if s.Key == key {
			return s, true
		}
	}
	return Scenario{}, false
}

// seedRecords 返回当前场景的演示记录（深拷贝由 Store 持有）。
func seedRecords() []*Record {
	mk := func(bizNo, name, status, priority, owner, channel, note string, version int) *Record {
		return &Record{
			BizNo:     bizNo,
			Name:      name,
			Version:   version,
			UpdatedAt: "2026-12-06T09:00:00+08:00",
			Fields: map[string]string{
				"status":   status,
				"priority": priority,
				"owner":    owner,
				"channel":  channel,
				"note":     note,
			},
		}
	}
	return []*Record{
		mk("CUST-1001", "华东·启明客户", "active", "P1", "u-lina", "online", "常规跟进，每周回访", 3),
		mk("CUST-1002", "华南·展途客户", "active", "P2", "u-wang", "offline", "", 2),
		mk("CUST-1003", "华北·恒泰客户", "suspended", "P1", "u-zhao", "partner", "等待合同条款确认", 5),
		mk("CUST-1004", "西南·新禾客户", "active", "P3", "u-lina", "online", "新签约，优先交付", 1),
		mk("CUST-1005", "华中·广汇客户", "closed", "P2", "u-wang", "offline", "项目已结项归档", 7),
		mk("CUST-1006", "东北·松源客户", "active", "P2", "u-zhao", "partner", "", 4),
	}
}

// legacySample 是结构固定的旧版批量环节导出样例，用于本地联调导入。
// conflict=true 时把 CUST-1003 的基线版本改旧，用于演示版本核对失败。
func legacySample(conflict bool) LegacyExport {
	baseVersion := 5
	if conflict {
		baseVersion = 4
	}
	return LegacyExport{
		Kind:          "batch_stage_export",
		TaskNo:        "BATCH-OLD-20250115-0007",
		SchemaVersion: "1.0.0",
		ExportedAt:    "2025-01-15T08:30:00Z",
		Scenario:      "standard",
		Selection:     []string{"CUST-1001", "CUST-1002", "CUST-1003"},
		Items: []LegacyItem{
			{BizNo: "CUST-1001", BaseVersion: 3, Changes: map[string]string{"priority": "P0", "owner": "u-lina"}},
			{BizNo: "CUST-1002", BaseVersion: 2, Changes: map[string]string{"status": "suspended", "note": "旧批次暂停跟进"}},
			{BizNo: "CUST-1003", BaseVersion: baseVersion, Changes: map[string]string{"status": "active", "note": "合同已确认，恢复跟进"}},
		},
	}
}

// legacyArchive 是服务端保存的旧批次归档，重放接口从这里取旧数据。
var legacyArchive = map[string]LegacyExport{
	"BATCH-OLD-20250115-0007": legacySample(true),
	"BATCH-OLD-20250202-0011": legacySample(false),
}

// demoMixedEdits 是“部分失败”场景预置的演示修改：
// 1001 优先级非法 P9；1002 负责人为停用账号；1003 备注超长；
// 1004/1006 合法；1005 为已关闭记录做非法状态回退。
func demoMixedEdits() map[string]map[string]string {
	return map[string]map[string]string{
		"CUST-1001": {"priority": "P9"},
		"CUST-1002": {"owner": "u-zhou"},
		"CUST-1003": {"note": "这是一条超过一百二十个字符的备注内容" + repeatText("超长填充", 30)},
		"CUST-1004": {"priority": "P1", "channel": "partner"},
		"CUST-1005": {"status": "active"},
		"CUST-1006": {"priority": "P3", "note": "批量调整为低优先级"},
	}
}

// demoValidEdits 是标准场景预置的全部合法修改。
func demoValidEdits() map[string]map[string]string {
	return map[string]map[string]string{
		"CUST-1001": {"priority": "P0", "note": "重点客户，升级优先级"},
		"CUST-1002": {"status": "suspended", "note": "客户预算调整，暂停跟进"},
		"CUST-1003": {"status": "active", "note": "合同条款确认，恢复跟进"},
		"CUST-1004": {"priority": "P1"},
		"CUST-1006": {"priority": "P3", "note": "常规降级"},
	}
}

func repeatText(s string, n int) string {
	out := ""
	for i := 0; i < n; i++ {
		out += s
	}
	return out
}
