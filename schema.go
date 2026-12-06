package main

// canonicalFields 是批量编辑支持的稳定字段，顺序即输出顺序，
// 跨场景/跨版本保持不变，联调方可以按 key 稳定匹配。
var canonicalFields = []FieldDef{
	{Key: "status", Label: "记录状态", Type: "select", Options: []string{"active", "suspended", "closed"}, Required: true},
	{Key: "priority", Label: "优先级", Type: "select", Options: []string{"P0", "P1", "P2", "P3"}, Required: true},
	{Key: "owner", Label: "负责人", Type: "select", Options: []string{"u-lina", "u-wang", "u-zhao", "u-zhou"}, Required: true},
	{Key: "channel", Label: "渠道", Type: "select", Options: []string{"online", "offline", "partner"}, Required: true},
	{Key: "note", Label: "备注", Type: "text", Required: false, MaxLen: 120},
}

var fieldByKey = func() map[string]FieldDef {
	m := make(map[string]FieldDef, len(canonicalFields))
	for _, f := range canonicalFields {
		m[f.Key] = f
	}
	return m
}()

// userNames 负责人展示名与在职状态（u-zhou 已停用，用于触发负责人校验）。
var userNames = map[string]string{
	"u-lina": "李娜",
	"u-wang": "王强",
	"u-zhao": "赵敏",
	"u-zhou": "周凯（已停用）",
}

var activeOwners = map[string]bool{
	"u-lina": true,
	"u-wang": true,
	"u-zhao": true,
	"u-zhou": false,
}

var statusLabels = map[string]string{
	"active":    "进行中",
	"suspended": "已暂停",
	"closed":    "已关闭",
}

var channelLabels = map[string]string{
	"online":  "线上",
	"offline": "线下",
	"partner": "合作方",
}

func fieldLabel(key string) string {
	if f, ok := fieldByKey[key]; ok {
		return f.Label
	}
	return key
}

// displayValue 把存储值转成中文展示，未识别值原样返回。
func displayValue(key, value string) string {
	switch key {
	case "status":
		if v, ok := statusLabels[value]; ok {
			return v
		}
	case "channel":
		if v, ok := channelLabels[value]; ok {
			return v
		}
	case "owner":
		if v, ok := userNames[value]; ok {
			return v
		}
	}
	return value
}
