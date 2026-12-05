package httpapi

import (
	"net/http"

	"draftcompare/internal/domain"
)

func (s *Server) stageRecords(w http.ResponseWriter, r *http.Request) {
	s.simulate(w, r)
	category := r.URL.Query().Get("category")
	records := s.Stage.Snapshot(category)
	writeJSON(w, http.StatusOK, map[string]any{
		"filter":  category,
		"count":   len(records),
		"records": records,
	})
}

type submitRequest struct {
	RecordIDs []string `json:"recordIds"`
}

func (s *Server) stageSubmit(w http.ResponseWriter, r *http.Request) {
	s.simulate(w, r)
	var req submitRequest
	if err := decode(r, &req); err != nil || len(req.RecordIDs) == 0 {
		writeError(w, http.StatusBadRequest, "recordIds must not be empty")
		return
	}
	if err := s.Stage.Submit(req.RecordIDs, s.Now()); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"submitted": req.RecordIDs,
		"status":    string(domain.StatusUnconfirmed),
		"message":   "records stay unconfirmed until receipts arrive",
	})
}

type receiptRequest struct {
	RecordID string `json:"recordId"`
	// UseMock lets the server derive the deterministic mock receipt. When
	// false the caller supplies an explicit outcome.
	UseMock   bool   `json:"useMock"`
	Accepted  bool   `json:"accepted"`
	ReceiptID string `json:"receiptId"`
	Reason    string `json:"reason"`
}

func (s *Server) stageReceipt(w http.ResponseWriter, r *http.Request) {
	var req receiptRequest
	if err := decode(r, &req); err != nil || req.RecordID == "" {
		writeError(w, http.StatusBadRequest, "recordId is required")
		return
	}
	receiptID, accepted, reason := req.ReceiptID, req.Accepted, req.Reason
	if req.UseMock {
		receiptID, accepted, reason = domain.MockReceipt(req.RecordID)
	}
	if receiptID == "" {
		writeError(w, http.StatusBadRequest, "receiptId is required")
		return
	}
	if err := s.Stage.Receipt(req.RecordID, receiptID, accepted, reason, s.Now()); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"recordId":  req.RecordID,
		"receiptId": receiptID,
		"accepted":  accepted,
		"reason":    reason,
	})
}

type checkpointRequest struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

func (s *Server) stageCheckpoint(w http.ResponseWriter, r *http.Request) {
	var req checkpointRequest
	if err := decode(r, &req); err != nil || req.ID == "" {
		writeError(w, http.StatusBadRequest, "id is required")
		return
	}
	checkpoint := s.Stage.SaveCheckpoint(req.ID, req.Label, s.Now())
	writeJSON(w, http.StatusCreated, checkpoint)
}

func (s *Server) stageGetCheckpoint(w http.ResponseWriter, r *http.Request) {
	category := r.URL.Query().Get("category")
	checkpoint, ok := s.Stage.Checkpoint(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "checkpoint not found")
		return
	}
	records := checkpoint.Records
	if category != "" {
		filtered := make([]domain.Record, 0, len(records))
		for _, record := range records {
			if record.Category == category {
				filtered = append(filtered, record)
			}
		}
		records = filtered
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"checkpoint": checkpoint,
		"filter":     category,
		"records":    records,
	})
}

func (s *Server) stageRestore(w http.ResponseWriter, r *http.Request) {
	records, err := s.Stage.RestoreCheckpoint(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"restoredCheckpointId": r.PathValue("id"),
		"count":                len(records),
		"records":              records,
	})
}
