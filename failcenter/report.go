package failcenter

import "sort"

// JobID returns the current job identifier (empty before CreateJob).
func (c *Center) JobID() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.jobID
}

// BuildReport assembles the full failure-task report: completed vs unexecuted
// ranges, active and resolved failure groups, retries and conflicts.
func (c *Center) BuildReport() (*Report, error) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.jobID == "" {
		return nil, ErrNoJob
	}
	now := c.now().UTC()
	rep := &Report{
		JobID:          c.jobID,
		GeneratedAt:    now,
		Total:          len(c.keyOrder),
		Completed:      []TaskKey{},
		Unexecuted:     []TaskKey{},
		ActiveGroups:   []GroupView{},
		ResolvedGroups: []GroupView{},
		Retries:        []RetryView{},
		Conflicts:      []Conflict{},
	}

	for _, keyStr := range c.keyOrder {
		k := c.keys[keyStr]
		if _, ok := c.succeeded[keyStr]; ok {
			rep.Completed = append(rep.Completed, k)
		} else {
			rep.Unexecuted = append(rep.Unexecuted, k)
		}
	}
	rep.CompletedCount = len(rep.Completed)
	rep.UnexecutedCount = len(rep.Unexecuted)

	gids := make([]string, 0, len(c.groups))
	for gid := range c.groups {
		gids = append(gids, gid)
	}
	sort.Strings(gids)
	for _, gid := range gids {
		g := c.groups[gid]
		records := append([]FailureRecord(nil), c.failures[g.key.String()]...)
		records = filterByErrorType(records, g.errorType)
		markSuperseded(records)
		view := GroupView{
			ID: g.id, InputID: g.key.InputID, Stage: g.key.Stage,
			ErrorType: g.errorType, Count: len(records), Records: records,
			Conflicts: append([]Conflict(nil), c.conflicts[g.key.String()]...),
		}
		if g.resolved {
			view.Status = "resolved"
			rep.ResolvedGroups = append(rep.ResolvedGroups, view)
		} else {
			view.Status = "active"
			rep.ActiveGroups = append(rep.ActiveGroups, view)
		}
	}

	retryIDs := make([]string, 0, len(c.retries))
	for id := range c.retries {
		retryIDs = append(retryIDs, id)
	}
	sort.Strings(retryIDs)
	for _, id := range retryIDs {
		view := c.retryView(c.retries[id])
		if view != nil {
			rep.Retries = append(rep.Retries, *view)
		}
	}

	for _, keyStr := range c.keyOrder {
		rep.Conflicts = append(rep.Conflicts, c.conflicts[keyStr]...)
	}
	return rep, nil
}

func filterByErrorType(records []FailureRecord, errorType string) []FailureRecord {
	out := make([]FailureRecord, 0, len(records))
	for _, r := range records {
		if r.ErrorType == errorType {
			out = append(out, r)
		}
	}
	return out
}

// markSuperseded flags every record except the newest per group, making the
// evidence chain explicit while keeping all records intact.
func markSuperseded(records []FailureRecord) {
	if len(records) <= 1 {
		return
	}
	newest := 0
	for i := 1; i < len(records); i++ {
		if records[i].At.After(records[newest].At) {
			newest = i
		}
	}
	for i := range records {
		if i != newest {
			records[i].Superseded = true
		}
	}
}
