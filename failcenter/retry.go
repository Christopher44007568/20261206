package failcenter

// RetryRequest asks the center to create new tasks for one failure group.
type RetryRequest struct {
	GroupID  string
	SourceID string
	Reason   string
}

// RetryGroup creates a fresh task only for the failed task key of the given
// group. Already-succeeded keys are skipped, which guarantees successful work
// is never executed twice. An active retry blocks duplicate retries.
func (c *Center) RetryGroup(req RetryRequest) (*RetryView, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.jobID == "" {
		return nil, ErrNoJob
	}
	g, ok := c.groups[req.GroupID]
	if !ok {
		return nil, ErrUnknownGroup
	}
	if g.resolved {
		return nil, ErrGroupResolved
	}
	for _, r := range c.retries {
		if r.groupID == req.GroupID && !r.canceled &&
			(r.status == RetryQueued || r.status == RetryRunning) {
			return nil, ErrRetryInFlight
		}
	}
	keyStr := g.key.String()
	if _, ok := c.succeeded[keyStr]; ok {
		// Defensive: completed range wins, never re-execute success.
		return nil, ErrAlreadySucceeded
	}

	attempt := c.nextAttempt(g.key)
	taskID := newID("task")
	retryID := newID("retry")
	now := c.now().UTC()
	if err := c.emit(Event{
		Type: evRetryCreated, JobID: c.jobID, RetryID: retryID, GroupID: g.id,
		TaskID: taskID, Key: &g.key, RetryStatus: RetryQueued, RetryKeys: []TaskKey{g.key},
		Reason: req.Reason, SourceID: req.SourceID, At: now,
	}); err != nil {
		return nil, err
	}
	if err := c.emit(Event{
		Type: evTaskQueued, JobID: c.jobID, TaskID: taskID, Key: &g.key,
		Attempt: attempt, SourceID: req.SourceID, RetryID: retryID, At: now,
	}); err != nil {
		return nil, err
	}
	return c.retryView(c.retries[retryID]), nil
}

// CancelRetry cancels queued retry tasks. Historical failure records and
// conflicts stay untouched, so the evidence of the original failure survives.
func (c *Center) CancelRetry(retryID, sourceID string) (*RetryView, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	r, ok := c.retries[retryID]
	if !ok {
		return nil, ErrUnknownRetry
	}
	if r.canceled || r.status == RetrySucceeded || r.status == RetryFailed {
		return c.retryView(r), nil
	}
	if err := c.emit(Event{
		Type: evRetryCanceled, JobID: c.jobID, RetryID: retryID,
		GroupID: r.groupID, SourceID: sourceID, At: c.now().UTC(),
	}); err != nil {
		return nil, err
	}
	// Emit an explicit cancellation event per still-queued retry task and drop
	// it from the pending queue. Replaying these events after a rebuild keeps
	// canceled work canceled, while failure history remains untouched.
	kept := c.pending[:0]
	for _, taskID := range c.pending {
		t := c.tasks[taskID]
		if t != nil && t.retryID == retryID && t.status == "queued" {
			if err := c.emit(Event{
				Type: evTaskCanceled, JobID: c.jobID, TaskID: taskID,
				Key: &t.key, SourceID: sourceID, At: c.now().UTC(),
			}); err != nil {
				return nil, err
			}
			continue
		}
		kept = append(kept, taskID)
	}
	c.pending = kept
	return c.retryView(r), nil
}

func (c *Center) nextAttempt(k TaskKey) int {
	maxAttempt := 0
	for _, t := range c.tasks {
		if t.key.String() == k.String() && t.attempt > maxAttempt {
			maxAttempt = t.attempt
		}
	}
	return maxAttempt + 1
}

func (c *Center) retryView(r *retryState) *RetryView {
	if r == nil {
		return nil
	}
	keys := make([]TaskKey, len(r.keys))
	copy(keys, r.keys)
	return &RetryView{
		ID: r.id, GroupID: r.groupID, Status: r.status, CreatedAt: r.createdAt,
		TaskKeys: keys, Reason: r.reason, SourceID: r.sourceID,
	}
}
