package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"

	"failcenter/failcenter"
)

// HTTPClient lets a worker talk to a remote httptest/real server while
// satisfying the same Service interface as the in-process center.
type HTTPClient struct {
	BaseURL    string
	HTTPClient *http.Client
	SourceID   string
}

func (c *HTTPClient) client() *http.Client {
	if c.HTTPClient != nil {
		return c.HTTPClient
	}
	return http.DefaultClient
}

func (c *HTTPClient) do(ctx context.Context, method, path string, body any) ([]byte, error) {
	return c.doAs(ctx, method, path, body, "")
}

func (c *HTTPClient) doAs(ctx context.Context, method, path string, body any, sourceID string) ([]byte, error) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if sourceID != "" {
		req.Header.Set("X-Source-ID", sourceID)
	} else if c.SourceID != "" {
		req.Header.Set("X-Source-ID", c.SourceID)
	}
	resp, err := c.client().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 300 {
		return raw, fmt.Errorf("worker: %s %s failed: %s %s", method, path, resp.Status, string(raw))
	}
	return raw, nil
}

// Claim requests the next pending task.
func (c *HTTPClient) Claim(workerID string) (*failcenter.TaskLease, error) {
	raw, err := c.doAs(context.Background(), http.MethodPost, "/tasks/claim", nil, workerID)
	if err != nil {
		// Translate the domain "empty queue" status for worker loop handling.
		if bytes.Contains(raw, []byte("claim_failed")) {
			return nil, failcenter.ErrNoPendingTask
		}
		return nil, err
	}
	var lease failcenter.TaskLease
	if err := json.Unmarshal(raw, &lease); err != nil {
		return nil, err
	}
	return &lease, nil
}

// ReportSuccess reports a successful task over HTTP.
func (c *HTTPClient) ReportSuccess(req failcenter.SuccessRequest) error {
	_, err := c.do(context.Background(), http.MethodPost, "/tasks/"+req.TaskID+"/success", nil)
	return err
}

// ReportFailure reports a failed task over HTTP.
func (c *HTTPClient) ReportFailure(req failcenter.FailureRequest) error {
	_, err := c.do(context.Background(), http.MethodPost,
		"/tasks/"+req.TaskID+"/failure",
		map[string]string{"errorType": req.ErrorType, "message": req.Message})
	return err
}
