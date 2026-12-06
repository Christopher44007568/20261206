package main

import "fmt"

// APIError 携带 HTTP 状态与稳定机器码，handler 统一转成 Envelope。
type APIError struct {
	Status int
	Code   string
	Msg    string
	Data   interface{}
}

func (e *APIError) Error() string { return fmt.Sprintf("%s: %s", e.Code, e.Msg) }

func NewAPIError(status int, code, msg string) *APIError {
	return &APIError{Status: status, Code: code, Msg: msg}
}

func ErrBadRequest(msg string) *APIError     { return NewAPIError(400, CodeBadRequest, msg) }
func ErrInvalidJSON(msg string) *APIError    { return NewAPIError(400, CodeInvalidJSON, msg) }
func ErrNotFound(code, msg string) *APIError { return NewAPIError(404, code, msg) }
func ErrConflict(code, msg string) *APIError { return NewAPIError(409, code, msg) }
func ErrInternal(msg string) *APIError       { return NewAPIError(500, CodeInternal, msg) }
