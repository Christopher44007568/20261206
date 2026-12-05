package main

import "fmt"

// PreviewRequest 是生成预演的请求：目标业务编号 + 一个或多个共同字段赋值。
type PreviewRequest struct {
	BizNos []string          `json:"bizNos"`
	Fields []FieldAssignment `json:"fields"`
}

// PreviewResponse 是预演结果。
type PreviewResponse struct {
	PreviewID string            `json:"previewId"`
	CreatedAt string            `json:"createdAt"`
	Fields    []FieldAssignment `json:"fields"`
	Rows      []PreviewRow      `json:"rows"`
	Counts    PreviewCounts     `json:"counts"`
}

// CreatePreview 生成一次预演会话（不写任何记录）。
func (a *App) CreatePreview(req PreviewRequest) (*PreviewResponse, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if len(req.BizNos) == 0 {
		return nil, badRequest("请至少选择一条记录再生成预演")
	}
	if len(req.Fields) == 0 {
		return nil, badRequest("请至少勾选一个共同字段并填写赋值")
	}
	seenField := map[string]bool{}
	for _, f := range req.Fields {
		def, ok := fieldByKey[f.Key]
		if !ok || !def.Bulkable {
			return nil, badRequest("未知或不可批量填充的字段：%s", f.Key)
		}
		if seenField[f.Key] {
			return nil, badRequest("字段重复提交：%s", f.Key)
		}
		seenField[f.Key] = true
	}

	a.previewSeq++
	pid := fmt.Sprintf("PV-%04d", a.previewSeq)
	recs := a.ds.ListByBizNos(req.BizNos)

	rows := make([]PreviewRow, 0, len(recs))
	originValues := make(map[string]map[string]string, len(recs))
	for _, rec := range recs {
		rid := pid + ":" + rec.BizNo
		rows = append(rows, classifyRecord(rec, req.Fields, rid))
		originValues[rec.BizNo] = make(map[string]string, len(rec.Values))
		for k, v := range rec.Values {
			originValues[rec.BizNo][k] = v
		}
	}

	sess := &PreviewSession{
		ID:              pid,
		CreatedAt:       nowStamp(),
		Fields:          append([]FieldAssignment(nil), req.Fields...),
		Rows:            rows,
		OriginSelection: append([]string(nil), req.BizNos...),
		OriginValues:    originValues,
		AppliedRowIDs:   map[string]bool{},
	}
	a.previews[pid] = sess
	c := countRows(rows)
	a.addActivityLocked("preview", fmt.Sprintf(
		"生成预演 %s：%d 条记录 — 将覆盖 %d · 将跳过 %d · 冲突 %d · 依赖未决 %d",
		pid, c.Total, c.Overwrite, c.Skip, c.Conflict, c.Dependency))

	return &PreviewResponse{
		PreviewID: pid,
		CreatedAt: sess.CreatedAt,
		Fields:    append([]FieldAssignment(nil), req.Fields...),
		Rows:      rows,
		Counts:    c,
	}, nil
}
