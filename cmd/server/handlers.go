package main

import (
	"encoding/json"
	"log"
	"net/http"

	"fieldorch/internal/orch"
	"fieldorch/internal/stage"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		log.Printf("write json: %v", err)
	}
}

func writeAPIError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"ok": false, "error": msg})
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		writeAPIError(w, http.StatusBadRequest, "请求体不是合法 JSON: "+err.Error())
		return false
	}
	return true
}

func (s *server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": "field-dependency-orchestrator",
		"stage":   stage.StageID,
		"time":    nowRFC3339(),
	})
}

func (s *server) handleSchema(w http.ResponseWriter, r *http.Request) {
	schema := s.orch.SchemaSnapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"schema":        schema,
		"initialValues": orch.SeedValues(),
		"stageContract": stage.AgreedFields,
	})
}

func (s *server) handleGraph(w http.ResponseWriter, r *http.Request) {
	g, cycles, err := s.orch.GraphSnapshot()
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "graph": g, "cycles": cycles})
}

func (s *server) handlePropose(w http.ResponseWriter, r *http.Request) {
	var change orch.Change
	if !decodeBody(w, r, &change) {
		return
	}
	report, err := s.orch.Propose(change)
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, err.Error())
		return
	}
	if report.Blocked {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"ok": false, "blocked": true, "report": report,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "report": report})
}

type confirmRequest struct {
	ProposalID string         `json:"proposalId"`
	Values     map[string]any `json:"values"`
}

func (s *server) handleConfirm(w http.ResponseWriter, r *http.Request) {
	var req confirmRequest
	if !decodeBody(w, r, &req) {
		return
	}
	schema, ev, err := s.orch.Confirm(req.ProposalID, req.Values)
	if err != nil {
		writeAPIError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "schema": schema, "evaluation": ev})
}

func (s *server) handleDiscard(w http.ResponseWriter, r *http.Request) {
	var req confirmRequest
	if !decodeBody(w, r, &req) {
		return
	}
	schema, ev, err := s.orch.Discard(req.ProposalID)
	if err != nil {
		writeAPIError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "schema": schema, "evaluation": ev})
}

type evaluateRequest struct {
	Values   map[string]any `json:"values"`
	FromStep string         `json:"fromStep"`
}

func (s *server) handleEvaluate(w http.ResponseWriter, r *http.Request) {
	var req evaluateRequest
	if !decodeBody(w, r, &req) {
		return
	}
	ev := s.orch.Evaluate(req.Values, req.FromStep)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "evaluation": ev})
}

func (s *server) handleSetDraft(w http.ResponseWriter, r *http.Request) {
	var req evaluateRequest
	if !decodeBody(w, r, &req) {
		return
	}
	s.orch.SetDraft(req.Values)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *server) handleSubmitAnswer(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Values map[string]any `json:"values"`
		StepID string         `json:"stepId"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	rec, ev, err := s.orch.SubmitAnswer(req.Values, req.StepID)
	if err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"ok": false, "error": err.Error(), "evaluation": ev,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "record": rec})
}

func (s *server) handleListAnswers(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "records": s.orch.History()})
}

func (s *server) handleReset(w http.ResponseWriter, r *http.Request) {
	s.orch.Reset()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"schema":        s.orch.SchemaSnapshot(),
		"initialValues": orch.SeedValues(),
	})
}

func (s *server) handleStageFetch(w http.ResponseWriter, r *http.Request) {
	var req stage.Request
	if !decodeBody(w, r, &req) {
		return
	}
	// 服务端以当前 schema 中该字段的数据源配置为准，补齐前置项契约。
	if req.FieldID != "" && len(req.RequiredPrereq) == 0 {
		schema := s.orch.SchemaSnapshot()
		if f := schema.FieldByID(req.FieldID); f != nil && f.Source != nil {
			req.RequiredPrereq = append([]string(nil), f.Source.Prereq...)
			if req.StageID == "" {
				req.StageID = f.Source.StageID
			}
		}
	}
	if req.StageID == "" {
		req.StageID = stage.StageID
	}
	result := s.stage.Fetch(r.Context(), req)
	writeJSON(w, http.StatusOK, result)
}

func (s *server) handleRaceTrace(w http.ResponseWriter, r *http.Request) {
	trace := stage.RunRaceDemo(r.Context(), s.stage)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "trace": trace})
}

func (s *server) handleMissingDemo(w http.ResponseWriter, r *http.Request) {
	result := stage.RunMissingPrereqDemo(r.Context(), s.stage)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": result})
}
