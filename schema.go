package main

// canonicalFields 定义表单批环节中稳定的共同字段。
// 字段 Key 与顺序跨轮次保持不变；数据服务按业务编号匹配后只更新值。
var canonicalFields = []FieldDef{
	{Key: "dept", Label: "所属部门", Type: "select", Options: []string{"华东一区", "华东二区", "华南区", "华北区"}, Bulkable: true},
	{Key: "followStatus", Label: "跟进状态", Type: "select", Options: []string{"待联系", "已联系", "已报价", "已成交"}, Bulkable: true},
	{Key: "owner", Label: "负责人", Type: "text", Bulkable: true, Protected: true},
	{Key: "priority", Label: "优先级", Type: "select", Options: []string{"高", "中", "低"}, Bulkable: true},
	{Key: "channel", Label: "来源渠道", Type: "select", Options: []string{"官网", "展会", "转介绍", "电话营销"}, Bulkable: true},
	{Key: "remark", Label: "备注", Type: "text", Bulkable: true},
}

var fieldByKey = func() map[string]FieldDef {
	m := make(map[string]FieldDef, len(canonicalFields))
	for _, f := range canonicalFields {
		m[f.Key] = f
	}
	return m
}()

var canonicalOrder = func() []string {
	order := make([]string, 0, len(canonicalFields))
	for _, f := range canonicalFields {
		order = append(order, f.Key)
	}
	return order
}()

func fieldLabel(key string) string {
	if f, ok := fieldByKey[key]; ok {
		return f.Label
	}
	return key
}

// validateAssignmentValue 校验赋值是否符合字段类型与选项约束。
func validateAssignmentValue(f FieldDef, value string) string {
	if value == "" {
		return "赋值为空"
	}
	if f.Type == "select" {
		for _, opt := range f.Options {
			if opt == value {
				return ""
			}
		}
		return "取值「" + value + "」不在字段「" + f.Label + "」的允许选项中"
	}
	if len([]rune(value)) > 120 {
		return "字段「" + f.Label + "」赋值超过 120 字"
	}
	return ""
}
