package failcenter

import (
	"crypto/sha256"
	"encoding/hex"
)

// groupID is deterministic from (input, stage, error type), so the same
// failure always lands in the same group, including after a rebuild.
func groupID(k TaskKey, errorType string) string {
	h := sha256.Sum256([]byte(k.String() + "|" + errorType))
	return "grp_" + hex.EncodeToString(h[:12])
}

// apply updates in-memory state from one event. It runs either during
// journal replay (no concurrency) or while the center mutex is held.
func (c *Center) apply(e Event) {
	if e.Seq > c.seq {
		c.seq = e.Seq
	}
	switch e.Type {
	case evJobCreated:
		c.jobID = e.JobID
		if e.Plan != nil {
			c.plan = *e.Plan
			c.keyOrder = nil
			for _, in := range e.Plan.Inputs {
				for _, st := range e.Plan.Stages {
					k := TaskKey{InputID: in, Stage: st}
					c.keys[k.String()] = k
					c.keyOrder = append(c.keyOrder, k.String())
				}
			}
		}
	case evTaskQueued:
		if e.Key == nil {
			return
		}
		keyStr := e.Key.String()
		if _, ok := c.keys[keyStr]; !ok {
			c.keys[keyStr] = *e.Key
			c.keyOrder = append(c.keyOrder, keyStr)
		}
		c.tasks[e.TaskID] = &taskState{
			id: e.TaskID, key: *e.Key, attempt: e.Attempt,
			status: "queued", sourceID: e.SourceID, enqueuedAt: e.At,
			retryID: e.RetryID,
		}
		c.pending = append(c.pending, e.TaskID)
	case evTaskClaimed:
		t := c.tasks[e.TaskID]
		if t == nil {
			return
		}
		t.status = "claimed"
		t.claimedAt = e.At
		t.leaseUntil = e.LeaseUntil
		t.sourceID = e.SourceID
		c.active[t.key.String()] = t.id
	case evTaskSucceeded:
		t := c.tasks[e.TaskID]
		if t == nil {
			return
		}
		t.status = "succeeded"
		delete(c.active, t.key.String())
		c.succeeded[t.key.String()] = SuccessInfo{At: e.At, SourceID: e.SourceID, Attempt: e.Attempt}
		for _, g := range c.groups {
			if g.key.String() == t.key.String() {
				g.resolved = true
			}
		}
		if t.retryID != "" {
			c.refreshRetry(t.retryID)
		}
	case evTaskFailed:
		t := c.tasks[e.TaskID]
		if t == nil || e.Key == nil {
			return
		}
		t.status = "failed"
		t.errorType = e.ErrorType
		t.message = e.Message
		delete(c.active, e.Key.String())
		rec := FailureRecord{
			At: e.At, SourceID: e.SourceID, Attempt: e.Attempt,
			ErrorType: e.ErrorType, Message: e.Message, RetryID: e.RetryID,
			TaskID: e.TaskID, TaskKey: *e.Key,
			GroupID: groupID(*e.Key, e.ErrorType),
		}
		keyStr := e.Key.String()
		c.failures[keyStr] = append(c.failures[keyStr], rec)
		gid := groupID(*e.Key, e.ErrorType)
		if _, ok := c.groups[gid]; !ok {
			c.groups[gid] = &groupState{id: gid, key: *e.Key, errorType: e.ErrorType}
		}
		if t.retryID != "" {
			c.refreshRetry(t.retryID)
		}
	case evRetryCreated:
		c.retries[e.RetryID] = &retryState{
			id: e.RetryID, groupID: e.GroupID, status: e.RetryStatus,
			createdAt: e.At, keys: e.RetryKeys, taskIDs: []string{e.TaskID},
			reason: e.Reason, sourceID: e.SourceID,
		}
	case evRetryCanceled:
		if r, ok := c.retries[e.RetryID]; ok {
			r.canceled = true
			r.status = RetryCanceled
		}
	case evTaskCanceled:
		if t := c.tasks[e.TaskID]; t != nil {
			t.status = "canceled"
		}
	case evConflictSeen:
		if e.Conflict != nil {
			ks := e.Conflict.TaskKey.String()
			c.conflicts[ks] = append(c.conflicts[ks], *e.Conflict)
		}
	}
}

// refreshRetry derives the retry status from its task states.
func (c *Center) refreshRetry(retryID string) {
	r := c.retries[retryID]
	if r == nil || r.canceled {
		return
	}
	allSucceeded, anyFailed, anyClaimed := true, false, false
	for _, id := range r.taskIDs {
		t := c.tasks[id]
		if t == nil {
			continue
		}
		switch t.status {
		case "succeeded":
		case "failed":
			anyFailed = true
			allSucceeded = false
		case "claimed":
			anyClaimed = true
			allSucceeded = false
		default:
			allSucceeded = false
		}
	}
	switch {
	case allSucceeded:
		r.status = RetrySucceeded
	case anyFailed:
		r.status = RetryFailed
	case anyClaimed:
		r.status = RetryRunning
	default:
		r.status = RetryQueued
	}
}
