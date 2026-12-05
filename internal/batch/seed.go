package batch

import (
	_ "embed"
	"encoding/json"
)

//go:embed seed-reset.json
var seedResetJSON []byte

type seedFile struct {
	Context struct {
		BatchID string   `json:"batchId"`
		Title   string   `json:"title"`
		Version string   `json:"version"`
		Records []Record `json:"records"`
	} `json:"context"`
}

func loadSeed() (string, string, []Record) {
	var seed seedFile
	if err := json.Unmarshal(seedResetJSON, &seed); err != nil {
		panic("invalid embedded seed data: " + err.Error())
	}
	if seed.Context.BatchID == "" {
		seed.Context.BatchID = BatchID
	}
	if seed.Context.Title == "" {
		seed.Context.Title = "批量编辑确认中心"
	}
	if seed.Context.Version == "" {
		seed.Context.Version = InitialVersion
	}
	if len(seed.Context.Records) == 0 {
		seed.Context.Records = initialRecordsFallback()
	}
	return seed.Context.BatchID, seed.Context.Title, cloneRecords(seed.Context.Records)
}

func initialRecordsFallback() []Record {
	return []Record{
		{ID: "REC-2026-001", Name: "星港供应链", Version: "REC-V101", Fields: map[string]string{"owner": "林岚", "region": "华东", "priority": "P2", "channel": "直销", "note": "重点客户"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-002", Name: "云栖设计", Version: "REC-V102", Fields: map[string]string{"owner": "陈默", "region": "华南", "priority": "P1", "channel": "线上", "note": "年度框架"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-003", Name: "北辰物流", Version: "REC-V103", Conflict: true, ConflictFields: []string{"region"}, ConflictReasons: []string{"跨区账号受区域白名单保护，不能随共同字段直接改为华东"}, Fields: map[string]string{"owner": "周远", "region": "华北", "priority": "P1", "channel": "经销商", "note": "跨区运输"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-004", Name: "澄海食品", Version: "REC-V104", Fields: map[string]string{"owner": "何晴", "region": "华南", "priority": "P2", "channel": "经销商", "note": "冷链备注"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-005", Name: "长风数据", Version: "REC-V105", Fields: map[string]string{"owner": "许川", "region": "西南", "priority": "P2", "channel": "线上", "note": ""}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-006", Name: "山海文旅", Version: "REC-V106", Conflict: true, ConflictFields: []string{"priority"}, ConflictReasons: []string{"P0 客户优先级锁定，共同降级为 P1 必须逐条例外确认"}, Fields: map[string]string{"owner": "苏禾", "region": "华中", "priority": "P0", "channel": "展会", "note": "文旅专项"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-007", Name: "青禾生物", Version: "REC-V107", Fields: map[string]string{"owner": "顾言", "region": "西北", "priority": "P1", "channel": "直销", "note": "合规资料齐全"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-008", Name: "麓山制造", Version: "REC-V108", Fields: map[string]string{"owner": "沈屹", "region": "华中", "priority": "P3", "channel": "直销", "note": "设备续约"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-009", Name: "钱江电商", Version: "REC-V109", Fields: map[string]string{"owner": "唐宁", "region": "华东", "priority": "P1", "channel": "线上", "note": "大促期间"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-010", Name: "塞外能源", Version: "REC-V110", Conflict: true, ConflictFields: []string{"priority", "channel"}, ConflictReasons: []string{"P0 与经销商渠道组合需风控例外，不能被共同字段批量覆盖"}, Fields: map[string]string{"owner": "韩朔", "region": "西北", "priority": "P0", "channel": "经销商", "note": "能源合同"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-011", Name: "楠溪农业", Version: "REC-V111", Fields: map[string]string{"owner": "林岚", "region": "华东", "priority": "P2", "channel": "展会", "note": "农产品"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
		{ID: "REC-2026-012", Name: "鹭岛科创", Version: "REC-V112", Fields: map[string]string{"owner": "陈默", "region": "华南", "priority": "P3", "channel": "线上", "note": "孵化器"}, UpdatedAt: "2026-12-06T01:10:00+08:00"},
	}
}

func cloneRecords(records []Record) []Record {
	result := make([]Record, 0, len(records))
	for _, record := range records {
		copied := record
		copied.Fields = cloneStringMap(record.Fields)
		copied.ConflictFields = append([]string(nil), record.ConflictFields...)
		copied.ConflictReasons = append([]string(nil), record.ConflictReasons...)
		result = append(result, copied)
	}
	return result
}
