package freeze

import "testing"

func TestCompareVersions(t *testing.T) {
	cases := []struct {
		name string
		a, b string
		want int
	}{
		{"equal", "1.2.0", "1.2.0", 0},
		{"older patch", "1.0.0", "1.0.1", -1},
		{"newer minor", "1.3.0", "1.2.9", 1},
		{"major dominates", "2.0.0", "1.9.9", 1},
		{"suffix ignored", "1.2.0-rc.1", "1.2.0", 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := CompareVersions(tc.a, tc.b)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.want {
				t.Fatalf("CompareVersions(%q,%q) = %d, want %d", tc.a, tc.b, got, tc.want)
			}
		})
	}
}

func TestCompareVersionsInvalid(t *testing.T) {
	for _, raw := range []string{"1.2", "v1.2.3", "1.x.0", ""} {
		if _, err := CompareVersions(raw, "1.0.0"); err == nil {
			t.Fatalf("expected error for %q", raw)
		}
	}
}

func TestIsSupported(t *testing.T) {
	if !IsSupported("1.0.0") {
		t.Fatal("minimum version should be supported")
	}
	if !IsSupported("2.0.0") {
		t.Fatal("newer version should be supported")
	}
	if IsSupported("0.9.9") {
		t.Fatal("older version should be rejected")
	}
	if IsSupported("garbage") {
		t.Fatal("invalid version should be rejected")
	}
}
