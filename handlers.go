package main

import (
	"encoding/json"
	"net/http"
	"strconv"
)

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"status":         "ok",
		"service":        serviceName,
		"schemaVersion":  s.catalog.SchemaVersion,
		"payloadVersion": s.catalog.PayloadVersion,
		"scenes":         len(s.catalog.Scenes),
		"time":           nowRFC3339(),
	})
}

func (s *Server) handleScenes(w http.ResponseWriter, r *http.Request) {
	type sceneSummary struct {
		ID              string `json:"id"`
		Title           string `json:"title"`
		Description     string `json:"description"`
		FieldID         string `json:"fieldId"`
		FrameCount      int    `json:"frameCount"`
		HasFinalConfirm bool   `json:"hasFinalConfirmation"`
		HasFailure      bool   `json:"hasFailure"`
	}
	summaries := make([]sceneSummary, 0, len(s.catalog.Scenes))
	for _, scene := range s.catalog.Scenes {
		hasFailure := false
		for _, frame := range scene.Frames {
			if frame.Fault != nil {
				hasFailure = true
				break
			}
		}
		summaries = append(summaries, sceneSummary{
			ID:              scene.ID,
			Title:           scene.Title,
			Description:     scene.Description,
			FieldID:         scene.FieldID,
			FrameCount:      len(scene.Frames),
			HasFinalConfirm: scene.FinalConfirmation != nil,
			HasFailure:      hasFailure,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"schemaVersion":  s.catalog.SchemaVersion,
		"payloadVersion": s.catalog.PayloadVersion,
		"scenes":         summaries,
	})
}

func (s *Server) handlePayload(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	options := PayloadOptions{
		SceneID:   query.Get("scene"),
		Source:    query.Get("source"),
		Version:   query.Get("version"),
		Filter:    query.Get("filter"),
		RequestID: query.Get("requestId"),
	}
	if rawFrame := query.Get("frame"); rawFrame != "" && rawFrame != "all" {
		frameIndex, err := strconv.Atoi(rawFrame)
		if err != nil {
			writeAPIError(w, &HTTPError{Status: http.StatusBadRequest, Code: "INVALID_FRAME_INDEX", Message: "frame 必须是整数或 all"})
			return
		}
		options.FrameIndex = &frameIndex
	}
	payload, err := BuildPayload(s.catalog, options)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

func decodeJSONObject(w http.ResponseWriter, r *http.Request) (map[string]any, bool) {
	var body map[string]any
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&body); err != nil {
		writeAPIError(w, &HTTPError{Status: http.StatusBadRequest, Code: "INVALID_JSON", Message: "请求体必须是 JSON 对象：" + err.Error()})
		return nil, false
	}
	return body, true
}

func (s *Server) handleAddTrace(w http.ResponseWriter, r *http.Request) {
	body, ok := decodeJSONObject(w, r)
	if !ok {
		return
	}
	event := s.ledger.AddEvent(body)
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "event": event})
}

func (s *Server) handleListTraces(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	events := s.ledger.ListEvents(
		query.Get("source"),
		query.Get("version"),
		query.Get("fieldId"),
		query.Get("kind"),
		query.Get("text"),
	)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "events": events, "count": len(events)})
}

func (s *Server) handleAddRecord(w http.ResponseWriter, r *http.Request) {
	body, ok := decodeJSONObject(w, r)
	if !ok {
		return
	}
	record := s.ledger.AddRecord(body)
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "record": record})
}

func (s *Server) handleListRecords(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	records := s.ledger.ListRecords(
		query.Get("source"),
		query.Get("version"),
		query.Get("fieldId"),
		query.Get("status"),
		query.Get("text"),
	)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "records": records, "count": len(records)})
}

func (s *Server) handleGetRecord(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	record, ok := s.ledger.GetRecord(id)
	if !ok {
		writeAPIError(w, &HTTPError{Status: http.StatusNotFound, Code: "READONLY_RECORD_NOT_FOUND", Message: "找不到只读记录：" + id})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "record": record})
}

func (s *Server) handleResumeRecord(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	record, receipt, err := s.ledger.ResumeRecord(id)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"receipt":           receipt,
		"record":            record,
		"finalConfirmation": record["finalConfirmation"],
	})
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	s.ledger.Reset()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reset": true})
}
