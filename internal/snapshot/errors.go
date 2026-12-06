package snapshot

import "errors"

var (
	ErrNotFound        = errors.New("not found")
	ErrRecordDeleted   = errors.New("record is deleted")
	ErrInvalidRequest  = errors.New("invalid request")
	ErrDiffNotSelected = errors.New("diff is not included in comparison")
	ErrRunCompleted    = errors.New("cross-page run is already completed")
	ErrFaultNotFound   = errors.New("fault step not found")
	ErrRestoreConflict = errors.New("restore request conflict")
)

type APIError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *APIError) Error() string { return e.Code + ": " + e.Message }

func NewAPIError(code, message string) *APIError {
	return &APIError{Code: code, Message: message}
}
