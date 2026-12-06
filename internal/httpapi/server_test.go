package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"testing/fstest"

	"cacheatlas/internal/model"
	"cacheatlas/internal/planner"
)

func testServer(t *testing.T) *Server {
	t.Helper()
	data, err := os.ReadFile("../../samples/catalog.json")
	if err != nil {
		t.Fatal(err)
	}
	catalog, err := model.ParseCatalog(data)
	if err != nil {
		t.Fatal(err)
	}
	return New(catalog, fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<html>test</html>")},
	})
}

func TestLocateAndCompareEndpoints(t *testing.T) {
	server := testServer(t)
	req := httptest.NewRequest(http.MethodGet, "/api/stub/samples/OR-240-0612", nil)
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("locate status = %d: %s", rec.Code, rec.Body)
	}
	var sample locatedSample
	if err := json.Unmarshal(rec.Body.Bytes(), &sample); err != nil {
		t.Fatal(err)
	}
	if sample.Module != "order-engine" || sample.Version != "2.4.0" {
		t.Fatalf("unexpected sample: %+v", sample)
	}

	req = httptest.NewRequest(http.MethodGet, "/api/stub/compare?leftBusinessNo=CK-140-0612&rightBusinessNo=CK-150-0612", nil)
	rec = httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("compare status = %d: %s", rec.Code, rec.Body)
	}
	var comparison comparisonResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &comparison); err != nil {
		t.Fatal(err)
	}
	if comparison.Value != -1 || comparison.Left == nil || comparison.Left.BusinessNo != "CK-140-0612" {
		t.Fatalf("unexpected comparison: %+v", comparison)
	}
}

func TestPlanAndValidateEndpoints(t *testing.T) {
	server := testServer(t)
	body := bytes.NewBufferString(`{
		"installed": {
			"checkout-core":"1.4.0","order-engine":"2.3.0","payment-gateway":"1.8.0",
			"pricing-rules":"3.1.0","inventory-sync":"2.0.0","audit-log":"1.2.0","session-guard":"4.0.0"
		},
		"targetModule":"checkout-core","targetVersion":"1.5.0"
	}`)
	req := httptest.NewRequest(http.MethodPost, "/api/plan", body)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("plan status = %d: %s", rec.Code, rec.Body)
	}
	var plan planner.Plan
	if err := json.Unmarshal(rec.Body.Bytes(), &plan); err != nil {
		t.Fatal(err)
	}
	if !plan.Executable || len(plan.Updates) != 4 {
		t.Fatalf("unexpected plan: %+v", plan)
	}

	body = bytes.NewBufferString(`{
		"installed": {
			"checkout-core":"1.4.0","order-engine":"2.4.0","payment-gateway":"1.8.0",
			"pricing-rules":"3.1.0","inventory-sync":"2.0.0","audit-log":"1.2.0","session-guard":"4.0.0"
		}
	}`)
	req = httptest.NewRequest(http.MethodPost, "/api/validate", body)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("validate status = %d: %s", rec.Code, rec.Body)
	}
	var validation validateResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &validation); err != nil {
		t.Fatal(err)
	}
	if validation.Valid || len(validation.Violations) == 0 {
		t.Fatalf("mixed cache should be rejected: %+v", validation)
	}
}
