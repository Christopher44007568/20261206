package failcenter

import (
	"errors"
	"sync"
	"time"
)

// Sentinel errors callers can match with errors.Is.
var (
	ErrJobExists        = errors.New("failcenter: job already exists")
	ErrNoJob            = errors.New("failcenter: no job initialized")
	ErrNoPendingTask    = errors.New("failcenter: no pending task")
	ErrUnknownTask      = errors.New("failcenter: unknown task")
	ErrTaskNotClaimed   = errors.New("failcenter: task is not claimed")
	ErrAlreadySucceeded = errors.New("failcenter: task key already succeeded")
	ErrGroupResolved    = errors.New("failcenter: failure group is already resolved")
	ErrRetryInFlight    = errors.New("failcenter: a retry for this group is already in flight")
	ErrUnknownGroup     = errors.New("failcenter: unknown failure group")
	ErrUnknownRetry     = errors.New("failcenter: unknown retry")
	ErrRetryNotQueued   = errors.New("failcenter: retry is not queued")
	ErrConflict         = errors.New("failcenter: conflicting failure report")
)

const defaultLease = 30 * time.Second

type taskState struct {
	id         string
	key        TaskKey
	attempt    int
	status     string // queued | claimed | succeeded | failed | canceled
	sourceID   string
	retryID    string
	enqueuedAt time.Time
	claimedAt  time.Time
	leaseUntil time.Time
	errorType  string
	message    string
}

type groupState struct {
	id        string
	key       TaskKey
	errorType string
	resolved  bool
}

type retryState struct {
	id        string
	groupID   string
	status    RetryStatus
	createdAt time.Time
	keys      []TaskKey
	taskIDs   []string
	reason    string
	sourceID  string
	canceled  bool
}

// Center is the failure report center. All mutating operations append a
// durable event before updating in-memory state, so rebuilding from the
// journal restores reports, completed ranges and pending work exactly.
type Center struct {
	journal Journal

	mu        sync.RWMutex
	seq       int64
	jobID     string
	plan      Plan
	keyOrder  []string
	keys      map[string]TaskKey
	tasks     map[string]*taskState
	active    map[string]string // task key string -> task id currently claimed
	succeeded map[string]SuccessInfo
	failures  map[string][]FailureRecord
	conflicts map[string][]Conflict
	groups    map[string]*groupState
	retries   map[string]*retryState
	pending   []string // FIFO of task ids
	lease     time.Duration
	now       func() time.Time
}

// NewInMemory creates a center backed by an in-memory journal (tests only).
func NewInMemory() *Center {
	c, err := openWithJournal(&memJournal{})
	if err != nil {
		panic(err)
	}
	return c
}

// Open creates or rebuilds a center from the durable journal in dir.
func Open(dir string) (*Center, error) {
	j, err := openFileJournal(dir)
	if err != nil {
		return nil, err
	}
	return openWithJournal(j)
}

func openWithJournal(j Journal) (*Center, error) {
	c := &Center{
		journal:   j,
		keys:      map[string]TaskKey{},
		tasks:     map[string]*taskState{},
		active:    map[string]string{},
		succeeded: map[string]SuccessInfo{},
		failures:  map[string][]FailureRecord{},
		conflicts: map[string][]Conflict{},
		groups:    map[string]*groupState{},
		retries:   map[string]*retryState{},
		lease:     defaultLease,
		now:       time.Now,
	}
	if err := j.Replay(func(e Event) error { c.apply(e); return nil }); err != nil {
		return nil, err
	}
	c.requeueExpiredLeases(c.now())
	return c, nil
}

// Close releases journal resources.
func (c *Center) Close() error { return c.journal.Close() }

// SetLeaseDuration overrides the claim lease (mainly used in tests to
// exercise lease expiry and reaping quickly).
func (c *Center) SetLeaseDuration(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.lease = d
}

func (c *Center) emit(e Event) error {
	c.seq++
	e.Seq = c.seq
	if e.At.IsZero() {
		e.At = c.now().UTC()
	}
	if err := c.journal.Append(e); err != nil {
		c.seq--
		return err
	}
	c.apply(e)
	return nil
}

// CreateJob initializes the job and enqueues one task per input/stage pair.
func (c *Center) CreateJob(plan Plan, sourceID string) (string, error) {
	planKeys, err := plan.keys()
	if err != nil {
		return "", err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.jobID != "" {
		return "", ErrJobExists
	}
	jobID := newID("job")
	now := c.now().UTC()
	if err := c.emit(Event{Type: evJobCreated, JobID: jobID, SourceID: sourceID, Plan: &plan}); err != nil {
		return "", err
	}
	for _, k := range planKeys {
		taskID := newID("task")
		if err := c.emit(Event{
			Type: evTaskQueued, JobID: jobID, TaskID: taskID, Key: &k,
			Attempt: 1, SourceID: sourceID, At: now,
		}); err != nil {
			return "", err
		}
	}
	return jobID, nil
}

// Claim hands the next pending task to a worker. Already-succeeded keys are
// never enqueued again, so a successful task can never be executed twice.
func (c *Center) Claim(workerID string) (*TaskLease, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.jobID == "" {
		return nil, ErrNoJob
	}
	c.requeueExpiredLeases(c.now())
	for len(c.pending) > 0 {
		taskID := c.pending[0]
		c.pending = c.pending[1:]
		t := c.tasks[taskID]
		if t == nil || t.status != "queued" {
			continue
		}
		leaseUntil := c.now().Add(c.lease).UTC()
		if err := c.emit(Event{
			Type: evTaskClaimed, JobID: c.jobID, TaskID: taskID,
			Key: &t.key, Attempt: t.attempt, SourceID: workerID, LeaseUntil: leaseUntil,
		}); err != nil {
			return nil, err
		}
		return &TaskLease{TaskID: taskID, JobID: c.jobID, Attempt: t.attempt, Key: t.key}, nil
	}
	return nil, ErrNoPendingTask
}

// ReapExpiredLeases returns claimed tasks whose lease has expired to the
// queue, preventing worker crashes from stranding work.
func (c *Center) ReapExpiredLeases() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.requeueExpiredLeases(c.now())
}

// requeueExpiredLeases must be called with c.mu held (or during rebuild).
func (c *Center) requeueExpiredLeases(now time.Time) int {
	requeued := 0
	for keyStr, taskID := range c.active {
		t := c.tasks[taskID]
		if t != nil && t.status == "claimed" && !t.leaseUntil.IsZero() && now.After(t.leaseUntil) {
			t.status = "queued"
			t.claimedAt = time.Time{}
			t.leaseUntil = time.Time{}
			c.pending = append(c.pending, taskID)
			delete(c.active, keyStr)
			requeued++
		}
	}
	return requeued
}
