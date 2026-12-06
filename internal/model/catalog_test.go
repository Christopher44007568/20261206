package model

import (
	"os"
	"testing"
)

func loadFixture(t *testing.T) Catalog {
	t.Helper()
	data, err := os.ReadFile("../../samples/catalog.json")
	if err != nil {
		t.Fatalf("read catalog: %v", err)
	}
	catalog, err := ParseCatalog(data)
	if err != nil {
		t.Fatalf("parse catalog: %v", err)
	}
	return catalog
}

func TestFindByBusinessNo(t *testing.T) {
	catalog := loadFixture(t)
	ref, ok := catalog.FindByBusinessNo(" or-240-0612 ")
	if !ok {
		t.Fatal("expected business number lookup to ignore spaces and case")
	}
	if ref.Module.ID != "order-engine" || ref.Version.Version != "2.4.0" {
		t.Fatalf("unexpected sample: %s@%s", ref.Module.ID, ref.Version.Version)
	}
	if _, ok := catalog.FindByBusinessNo("MISSING-001"); ok {
		t.Fatal("missing business number must not resolve")
	}
}
