package worker

import (
	"context"
	"errors"
	"sync/atomic"
	"time"

	"failcenter/failcenter"
)

// Config tunes a Worker. Zero values are replaced with sensible defaults.
type Config struct {
	ID        string
	Handler   StepHandler
	IdleSleep time.Duration // pause when no task is available
}

// Worker polls the center and executes claimed tasks.
type Worker struct {
	svc       Service
	id        string
	handler   StepHandler
	idle      time.Duration
	processed atomic.Int64
	failed    atomic.Int64
}

// New constructs a worker. The worker id is used as the request source id so
// every claim and report is attributable.
func New(svc Service, cfg Config) *Worker {
	if cfg.ID == "" {
		cfg.ID = "worker"
	}
	if cfg.IdleSleep <= 0 {
		cfg.IdleSleep = 20 * time.Millisecond
	}
	return &Worker{
		svc: svc, id: cfg.ID, handler: cfg.Handler, idle: cfg.IdleSleep,
	}
}

// Stats returns processed and failed task counts since startup.
func (w *Worker) Stats() (processed, failed int64) {
	return w.processed.Load(), w.failed.Load()
}

// Run polls until the context is canceled. A rebuilt worker simply resumes:
// already-succeeded keys are never re-enqueued by the center.
func (w *Worker) Run(ctx context.Context) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		lease, err := w.svc.Claim(w.id)
		if errors.Is(err, failcenter.ErrNoPendingTask) {
			if !sleep(ctx, w.idle) {
				return ctx.Err()
			}
			continue
		}
		if err != nil {
			return err
		}
		w.execute(ctx, lease)
	}
}

// ProcessOne claims and executes at most one task, returning false when the
// queue is empty. Useful in tests and for controlled local debugging.
func (w *Worker) ProcessOne(ctx context.Context) (bool, error) {
	lease, err := w.svc.Claim(w.id)
	if errors.Is(err, failcenter.ErrNoPendingTask) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	w.execute(ctx, lease)
	return true, nil
}

func (w *Worker) execute(ctx context.Context, lease *failcenter.TaskLease) {
	err := w.handler(ctx, lease.Key.InputID, lease.Key.Stage, lease.Attempt)
	w.processed.Add(1)
	if err == nil {
		_ = w.svc.ReportSuccess(failcenter.SuccessRequest{
			TaskID: lease.TaskID, SourceID: w.id,
		})
		return
	}
	w.failed.Add(1)
	failReq := failcenter.FailureRequest{
		TaskID: lease.TaskID, SourceID: w.id,
		ErrorType: "handler_error",
		Message:   err.Error(),
	}
	var classified Failure
	if errors.As(err, &classified) {
		failReq.ErrorType = classified.ErrorType
		failReq.Message = classified.Message
	}
	_ = w.svc.ReportFailure(failReq)
}

func sleep(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
