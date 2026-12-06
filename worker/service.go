// Package worker implements the task-execution side: it claims tasks from the
// failure report center, runs each stage through a user-provided handler, and
// reports success or failure. All durable state lives in the center, so a
// worker process can be rebuilt and resume without re-running successes.
package worker

import (
	"context"

	"failcenter/failcenter"
)

// Failure is returned by a StepHandler to classify what went wrong. ErrorType
// drives failure grouping; Message is shown in diffs on conflicts.
type Failure struct {
	ErrorType string
	Message   string
}

func (f Failure) Error() string { return f.ErrorType + ": " + f.Message }

// StepHandler executes one (input, stage) unit. Returning a *Failure reports a
// classified failure; any other error is reported as errorType "handler_error".
type StepHandler func(ctx context.Context, inputID, stage string, attempt int) error

// Service is the subset of the center the worker depends on. The HTTP client
// below implements it, which keeps the worker identical in-process and remote.
type Service interface {
	Claim(workerID string) (*failcenter.TaskLease, error)
	ReportSuccess(req failcenter.SuccessRequest) error
	ReportFailure(req failcenter.FailureRequest) error
}
