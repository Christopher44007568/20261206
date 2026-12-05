package stage

import (
	"fmt"
	"time"
)

func seedData(now time.Time) Data {
	return Data{
		ID:        "CST-COMPONENT-0009",
		Title:     "组件状态时间线联调单",
		Owner:     "林岚",
		Priority:  "high",
		Note:      "恢复节点后先核对外部版本，再决定是否载入新数据。",
		UpdatedAt: now,
		Items: []DataItem{
			{ID: "ITEM-01", Name: "状态快照字段", State: "recorded"},
			{ID: "ITEM-02", Name: "渲染结果签名", State: "rendered"},
			{ID: "ITEM-03", Name: "监听器与定时器归属", State: "guarded"},
			{ID: "ITEM-04", Name: "旧请求结果隔离", State: "protected"},
		},
	}
}

func nextExternalData(current Data, revision int64, kind string, now time.Time) Data {
	next := cloneData(current)
	next.UpdatedAt = now
	if kind == "note" {
		next.Note = fmt.Sprintf("外部数据第 %d 次更新：核对版本后可载入，旧确认不会被旧请求覆盖。", revision)
		return next
	}
	next.Title = fmt.Sprintf("组件状态时间线联调单（外部更新 %d）", revision)
	next.Priority = "urgent"
	if len(next.Items) > 0 {
		next.Items[0].State = "version-checked"
	}
	if len(next.Items) > 2 {
		next.Items[2].State = "single-binding"
	}
	return next
}
