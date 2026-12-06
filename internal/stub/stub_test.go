package stub

import (
	"os"
	"testing"

	"cacheatlas/internal/model"
)

func TestLocateAndCompareByBusinessNo(t *testing.T) {
	data, err := os.ReadFile("../../samples/catalog.json")
	if err != nil {
		t.Fatal(err)
	}
	catalog, err := model.ParseCatalog(data)
	if err != nil {
		t.Fatal(err)
	}
	locator := New(catalog)
	ref, err := locator.LocateByBusinessNo("ck-140-0612")
	if err != nil {
		t.Fatal(err)
	}
	if ref.Module.ID != "checkout-core" || ref.Version.Version != "1.4.0" {
		t.Fatalf("unexpected sample: %+v", ref)
	}
	comparison, err := locator.CompareByBusinessNo("CK-140-0612", "CK-150-0612")
	if err != nil {
		t.Fatal(err)
	}
	if comparison.Value != -1 || comparison.Relation != "older" {
		t.Fatalf("unexpected comparison: %+v", comparison)
	}
	if comparison.Left.Version.BusinessNo != "CK-140-0612" {
		t.Fatalf("comparison must retain located sample sources: %+v", comparison)
	}
}
