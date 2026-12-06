package samples

import "testing"

func TestGetByVersion(t *testing.T) {
	s, err := Get(BizID, "1.0.0")
	if err != nil {
		t.Fatalf("Get 1.0.0: %v", err)
	}
	if s.RuleLang != "zh" || len(s.Fields) != 2 {
		t.Fatalf("1.0.0 样例不符合预期: %+v", s)
	}

	s2, err := Get(BizID, "2.0.0")
	if err != nil {
		t.Fatalf("Get 2.0.0: %v", err)
	}
	if s2.RuleLang != "ko" || len(s2.Fields) != 3 {
		t.Fatalf("2.0.0 样例不符合预期: %+v", s2)
	}
}

func TestGetDefaultLatest(t *testing.T) {
	s, err := Get(BizID, "")
	if err != nil {
		t.Fatalf("Get default: %v", err)
	}
	if s.Version != "2.0.0" {
		t.Fatalf("默认版本应为 2.0.0, 实际 %s", s.Version)
	}
}

func TestVersionsSorted(t *testing.T) {
	got, err := Versions(BizID)
	if err != nil {
		t.Fatalf("Versions: %v", err)
	}
	want := []string{"1.0.0", "1.1.0", "2.0.0"}
	if len(got) != len(want) {
		t.Fatalf("版本数量不符: %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("版本顺序不符: got %v want %v", got, want)
		}
	}
}

func TestUnknownBizOrVersion(t *testing.T) {
	if _, err := Get("missing-biz", ""); err != ErrNotFound {
		t.Fatalf("未知业务标识应返回 ErrNotFound, got %v", err)
	}
	if _, err := Get(BizID, "9.9.9"); err != ErrNotFound {
		t.Fatalf("未知版本应返回 ErrNotFound, got %v", err)
	}
}

func TestCompareVersion(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"1.0.0", "1.1.0", -1},
		{"2.0.0", "1.9.9", 1},
		{"1.1.0", "1.1.0", 0},
	}
	for _, c := range cases {
		if got := compareVersion(c.a, c.b); got != c.want {
			t.Fatalf("compareVersion(%s,%s)=%d want %d", c.a, c.b, got, c.want)
		}
	}
}
