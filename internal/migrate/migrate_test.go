package migrate

import "testing"

func TestLegacyV1Migration(t *testing.T) {
	res := MigrateQuery("q=shoes&fq=color:red,size:42&rows=50&p=3&anchor=item-7")
	if res.FromVersion != V1 || res.State.Version != V2 {
		t.Fatalf("version mapping wrong: %+v", res)
	}
	st := res.State
	if st.Keyword != "shoes" || st.Size != 50 || st.Page != 3 || st.Scroll != "item-7" {
		t.Fatalf("state not preserved: %+v", st)
	}
	if len(st.Facets) != 2 || st.Facets[0].Field != "color" || st.Facets[1].Value != "42" {
		t.Fatalf("facets not preserved: %+v", st.Facets)
	}
	if len(res.Warnings) != 0 {
		t.Fatalf("clean legacy URL must not warn: %+v", res.Warnings)
	}
	if res.CanonicalQuery != "v=2&q=shoes&f=color%3Ared&f=size%3A42&size=50&page=3&scroll=item-7" {
		t.Fatalf("canonical query mismatch: %s", res.CanonicalQuery)
	}
}

func TestCorruptParamsDroppedIndividually(t *testing.T) {
	res := MigrateQuery("v=2&q=phone&f=badfacet,color:blue&size=99&page=-2&scroll=BAD ANCHOR&utm=keepme")
	if res.State.Keyword != "phone" {
		t.Fatal("valid keyword must survive corrupt siblings")
	}
	if len(res.State.Facets) != 1 || res.State.Facets[0].Value != "blue" {
		t.Fatalf("valid facet must survive, corrupt one dropped: %+v", res.State.Facets)
	}
	if res.State.Size != DefaultPageSize {
		t.Fatalf("corrupt size falls back to default, got %d", res.State.Size)
	}
	if res.State.Page != 1 {
		t.Fatalf("corrupt page resets to 1, got %d", res.State.Page)
	}
	if res.State.Scroll != "" {
		t.Fatalf("corrupt anchor must be dropped, got %q", res.State.Scroll)
	}
	if len(res.Warnings) != 4 {
		t.Fatalf("expected 4 targeted warnings, got %+v", res.Warnings)
	}
	for _, w := range res.Warnings {
		if !w.Dropped {
			t.Fatalf("corrupt known params must be marked dropped: %+v", w)
		}
	}
	if !contains(res.CanonicalQuery, "utm=keepme") {
		t.Fatalf("unknown params must pass through: %s", res.CanonicalQuery)
	}
	if contains(res.CanonicalQuery, "BAD") {
		t.Fatalf("corrupt anchor leaked into canonical URL: %s", res.CanonicalQuery)
	}
}

func TestIdempotentCanonicalRoundTrip(t *testing.T) {
	first := MigrateQuery("q=lamp&fq=brand:acme&rows=10")
	second := MigrateQuery(first.CanonicalQuery)
	if second.CanonicalQuery != first.CanonicalQuery {
		t.Fatalf("canonical URL must be stable: %q != %q", first.CanonicalQuery, second.CanonicalQuery)
	}
	if len(second.Warnings) != 0 {
		t.Fatalf("re-parsing canonical URL must not warn: %+v", second.Warnings)
	}
}

func TestEmptyQueryKeepsDefaultState(t *testing.T) {
	res := MigrateQuery("")
	if res.State.Size != DefaultPageSize || res.State.Page != 1 || res.State.Keyword != "" {
		t.Fatalf("unexpected default state: %+v", res.State)
	}
	if len(res.State.Facets) != 0 || len(res.Warnings) != 0 {
		t.Fatalf("empty query should be clean: %+v", res)
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
