package failcenter

// SuccessRequest reports that a claimed task finished successfully.
type SuccessRequest struct {
	TaskID   string
	SourceID string
}

// FailureRequest reports that a claimed task failed. ErrorType drives the
// grouping; Message carries the human-readable detail used for diffs.
type FailureRequest struct {
	TaskID    string
	ErrorType string
	Message   string
	SourceID  string
}

// ReportSuccess marks a claimed task succeeded. A late success for a key that
// already succeeded is an idempotent no-op; a late success while another task
// for the same key is still claimed is recorded as a conflict and rejected.
func (c *Center) ReportSuccess(req SuccessRequest) error {
	if req.TaskID == "" {
		return ErrUnknownTask
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	t := c.tasks[req.TaskID]
	if t == nil {
		return ErrUnknownTask
	}
	keyStr := t.key.String()
	if _, ok := c.succeeded[keyStr]; ok {
		return c.recordConflict(Conflict{
			SourceID: req.SourceID, TaskKey: t.key,
			Kind:     "success_after_success",
			Detail:   "task key already succeeded; duplicate completion is ignored",
			Existing: c.succeeded[keyStr],
			Incoming: map[string]any{"taskId": req.TaskID, "attempt": t.attempt},
		}, t, req.SourceID)
	}
	if otherID, ok := c.active[keyStr]; ok && otherID != req.TaskID {
		return c.recordConflict(Conflict{
			SourceID: req.SourceID, TaskKey: t.key,
			Kind:     "concurrent_completion",
			Detail:   "another task for the same key is still claimed",
			Existing: map[string]any{"taskId": otherID},
			Incoming: map[string]any{"taskId": req.TaskID, "attempt": t.attempt},
		}, t, req.SourceID)
	}
	if t.status != "claimed" {
		return ErrTaskNotClaimed
	}
	return c.emit(Event{
		Type: evTaskSucceeded, JobID: c.jobID, TaskID: req.TaskID,
		Key: &t.key, Attempt: t.attempt, SourceID: req.SourceID,
	})
}

// ReportFailure records a failure and appends immutable evidence to the
// matching (input, stage, error type) group. Conflicts are surfaced but never
// destroy historical evidence.
func (c *Center) ReportFailure(req FailureRequest) error {
	if req.ErrorType == "" {
		req.ErrorType = "unknown"
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	t := c.tasks[req.TaskID]
	if t == nil {
		return ErrUnknownTask
	}
	keyStr := t.key.String()
	divergent := false

	if info, ok := c.succeeded[keyStr]; ok {
		// A failure arriving after success cannot undo the completed range;
		// keep the fact visible as a conflict instead.
		return c.recordConflict(Conflict{
			SourceID: req.SourceID, TaskKey: t.key,
			Kind:   "failure_after_success",
			Detail: "failure report rejected because the task key already succeeded",
			Diffs: []FieldDiff{
				{Field: "state", Existing: "succeeded", Incoming: "failed:" + req.ErrorType},
			},
			Existing: info,
			Incoming: map[string]any{"errorType": req.ErrorType, "message": req.Message,
				"taskId": req.TaskID, "attempt": t.attempt},
		}, t, req.SourceID)
	}
	if t.status != "claimed" {
		return ErrTaskNotClaimed
	}

	// Same key + error type but different message: conflicting reports for the
	// same failure. Both payloads and a field-level diff are retained.
	if prior := lastFailure(c.failures[keyStr], req.ErrorType); prior != nil &&
		prior.Message != req.Message {
		divergent = true
		conf := Conflict{
			SourceID: req.SourceID, TaskKey: t.key,
			Kind:   "failure_payload_divergence",
			Detail: "two failure reports for the same input/stage/error type carry different messages",
			Diffs: []FieldDiff{
				{Field: "message", Existing: prior.Message, Incoming: req.Message},
				{Field: "sourceId", Existing: prior.SourceID, Incoming: req.SourceID},
			},
			Existing: prior,
			Incoming: map[string]any{"errorType": req.ErrorType, "message": req.Message,
				"taskId": req.TaskID, "attempt": t.attempt},
		}
		conf.At = c.now().UTC()
		if err := c.emit(Event{
			Type: evConflictSeen, JobID: c.jobID, TaskID: t.id,
			Key: &t.key, SourceID: req.SourceID, Conflict: &conf,
		}); err != nil {
			return err
		}
	}

	if err := c.emit(Event{
		Type: evTaskFailed, JobID: c.jobID, TaskID: req.TaskID,
		Key: &t.key, Attempt: t.attempt, ErrorType: req.ErrorType,
		Message: req.Message, SourceID: req.SourceID, RetryID: t.retryID,
	}); err != nil {
		return err
	}
	if divergent {
		return ErrConflict
	}
	return nil
}

func lastFailure(records []FailureRecord, errorType string) *FailureRecord {
	for i := len(records) - 1; i >= 0; i-- {
		if records[i].ErrorType == errorType {
			r := records[i]
			return &r
		}
	}
	return nil
}

// recordConflict appends a conflict event and returns ErrConflict so callers
// know the report was not applied as a normal state transition.
func (c *Center) recordConflict(conf Conflict, t *taskState, sourceID string) error {
	conf.At = c.now().UTC()
	if conf.SourceID == "" {
		conf.SourceID = sourceID
	}
	if err := c.emit(Event{
		Type: evConflictSeen, JobID: c.jobID, TaskID: t.id,
		Key: &t.key, SourceID: sourceID, Conflict: &conf,
	}); err != nil {
		return err
	}
	return ErrConflict
}
