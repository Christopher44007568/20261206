package wizard

import "fmt"

// AssignRequest is one row update inside a batch assign call.
type AssignRequest struct {
	RowID      string `json:"rowId"`
	Stage      string `json:"stage"`
	Skipped    bool   `json:"skipped"`
	SkipReason string `json:"skipReason"`
	SkipNote   string `json:"skipNote"`
}

// AssignResult is the incremental outcome of a batch update. Only rows that
// actually changed appear in Affected; untouched rows keep their version.
type AssignResult struct {
	Affected    map[string]*AssignmentRow `json:"affected"`
	AffectedIDs []string                  `json:"affectedIds"`
	Region      string                    `json:"region"`
	Recomputed  int                       `json:"recomputed"`
	TotalRows   int                       `json:"totalRows"`
}

// ValidateAssign enforces the rule for a deleted source object: the user may
// only skip it and must record a reason. Direct assignment is rejected.
func ValidateAssign(rows map[string]*AssignmentRow, req AssignRequest) error {
	row, ok := rows[req.RowID]
	if !ok {
		return fmt.Errorf("row %s not found", req.RowID)
	}
	if row.Deleted {
		if !req.Skipped {
			return fmt.Errorf("source object %s was deleted; it can only be skipped", row.Object)
		}
		if req.SkipReason == "" {
			return fmt.Errorf("a skip reason is required when skipping deleted object %s", row.Object)
		}
		if req.SkipReason == ReasonManualSkip && req.SkipNote == "" {
			return fmt.Errorf("a note is required for manual skip of %s", row.Object)
		}
		return nil
	}
	if req.Skipped && req.SkipReason == "" {
		return fmt.Errorf("skip reason required for row %s", req.RowID)
	}
	if req.Skipped && req.SkipReason == ReasonManualSkip && req.SkipNote == "" {
		return fmt.Errorf("a note is required for manual skip of row %s", req.RowID)
	}
	if !req.Skipped && req.Stage == "" {
		return fmt.Errorf("stage required for non-skipped row %s", req.RowID)
	}
	return nil
}

// ApplyAssignBatch applies a set of row updates incrementally. It validates
// each request, mutates only affected rows, bumps their versions and returns
// a minimal region result so the UI can re-render just the changed rows.
func ApplyAssignBatch(rows map[string]*AssignmentRow, reqs []AssignRequest) (*AssignResult, error) {
	// Validate the entire batch first so a rejected request never partially
	// mutates the grid.
	for _, req := range reqs {
		if err := ValidateAssign(rows, req); err != nil {
			return nil, err
		}
	}
	result := &AssignResult{Affected: map[string]*AssignmentRow{}}
	region := ""
	for _, req := range reqs {
		row := rows[req.RowID]
		if !rowChanged(row, req) {
			continue
		}
		if region == "" {
			region = row.ID
		}
		row.Stage = req.Stage
		row.Skipped = req.Skipped
		row.SkipReason = req.SkipReason
		row.SkipNote = req.SkipNote
		row.Version++
		result.Affected[row.ID] = cloneRow(row)
		result.AffectedIDs = append(result.AffectedIDs, row.ID)
		result.Recomputed++
	}
	result.Region = region
	result.TotalRows = len(rows)
	return result, nil
}

func rowChanged(row *AssignmentRow, req AssignRequest) bool {
	return row.Stage != req.Stage ||
		row.Skipped != req.Skipped ||
		row.SkipReason != req.SkipReason ||
		row.SkipNote != req.SkipNote
}

func cloneRow(r *AssignmentRow) *AssignmentRow {
	cp := *r
	return &cp
}
