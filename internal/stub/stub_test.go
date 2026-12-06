package stub

import (
	"testing"
	"time"

	"localization-priority-queue/internal/copyqueue"
)

func TestVersionCatalogMarksCurrentAndLegacy(t *testing.T) {
	versions := VersionCatalog()
	if len(versions) != 2 {
		t.Fatalf("versions = %d, want 2", len(versions))
	}
	if versions[0].APIVersion != copyqueue.APIVersionV1 || versions[0].ResponseVersion != copyqueue.ResponseVersionV1 || !versions[0].LegacyShape {
		t.Fatalf("v1 catalog = %+v", versions[0])
	}
	if versions[1].APIVersion != copyqueue.APIVersionV2 || versions[1].ResponseVersion != copyqueue.ResponseVersionV2 || !versions[1].Current {
		t.Fatalf("v2 catalog = %+v", versions[1])
	}
}

func TestPlanResultsDifferByResponseVersion(t *testing.T) {
	fixed := time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)
	deadline := fixed.Add(2 * time.Hour)
	request := PlanRequest{
		Now: &fixed,
		Sources: []PlanSource{{
			Text: "开始免费试用", VisitOrder: 1, VisibleRatio: 1, Importance: 95, Deadline: &deadline,
		}},
	}

	stub := New()
	v1 := stub.Plan(requestWithVersion(request, copyqueue.APIVersionV1))
	v2 := stub.Plan(requestWithVersion(request, copyqueue.APIVersionV2))

	if v1.ResponseVersion != copyqueue.ResponseVersionV1 || v1.APIVersion != "v1" {
		t.Fatalf("v1 response marker = %+v", v1)
	}
	if v2.ResponseVersion != copyqueue.ResponseVersionV2 || v2.APIVersion != "v2" {
		t.Fatalf("v2 response marker = %+v", v2)
	}
	if v1.Results[0].Priority != 98 || v1.Results[0].Components != nil {
		t.Fatalf("v1 legacy result = %+v", v1.Results[0])
	}
	if v2.Results[0].Priority != 0 || v2.Results[0].Components == nil {
		t.Fatalf("v2 rich result = %+v", v2.Results[0])
	}
	if v1.ResultVersion == v2.ResultVersion || !hasPrefix(v1.ResultVersion, "RESULT-V1-") || !hasPrefix(v2.ResultVersion, "RESULT-V2-") {
		t.Fatalf("result versions not version-distinguished: %s / %s", v1.ResultVersion, v2.ResultVersion)
	}
}

func requestWithVersion(request PlanRequest, version string) PlanRequest {
	request.APIVersion = version
	return request
}

func hasPrefix(value, prefix string) bool {
	return len(value) >= len(prefix) && value[:len(prefix)] == prefix
}
