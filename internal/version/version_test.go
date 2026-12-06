package version

import "testing"

func TestCompare(t *testing.T) {
	tests := []struct {
		left, right string
		want        int
	}{
		{"1.2.3", "1.2.3", 0},
		{"1.2.3", "1.10.0", -1},
		{"2.0.0", "1.9.9", 1},
		{"1.0.0-beta.2", "1.0.0", -1},
		{"1.0.0-beta.2", "1.0.0-beta.1", 1},
		{"v1.2.3", "1.2.3", 0},
	}
	for _, test := range tests {
		got, err := Compare(test.left, test.right)
		if err != nil {
			t.Fatalf("Compare(%q, %q): %v", test.left, test.right, err)
		}
		if got != test.want {
			t.Errorf("Compare(%q, %q) = %d, want %d", test.left, test.right, got, test.want)
		}
	}
}

func TestSatisfies(t *testing.T) {
	tests := []struct {
		candidate, constraint string
		want                  bool
	}{
		{"2.4.0", "^2.3.0", true},
		{"3.0.0", "^2.3.0", false},
		{"3.2.1", "~3.2.0", true},
		{"3.3.0", "~3.2.0", false},
		{"1.8.2", ">=1.8.0 <1.9.0", true},
		{"1.9.0", ">=1.8.0 <1.9.0", false},
		{"0.2.4", "^0.2.0", true},
		{"0.3.0", "^0.2.0", false},
		{"0.0.3", "^0.0.3", true},
		{"0.0.4", "^0.0.3", false},
		{"4.0.0", "*", true},
	}
	for _, test := range tests {
		if got := Satisfies(test.candidate, test.constraint); got != test.want {
			t.Errorf("Satisfies(%q, %q) = %v, want %v", test.candidate, test.constraint, got, test.want)
		}
	}
}
