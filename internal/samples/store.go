package samples

import (
	"errors"
	"sort"
)

// ErrNotFound 表示业务标识或版本不存在。
var ErrNotFound = errors.New("sample not found")

// store 以 bizId -> version -> Sample 组织样例。
var store = map[string]map[string]Sample{}

func register(s Sample) {
	if store[s.BizID] == nil {
		store[s.BizID] = map[string]Sample{}
	}
	store[s.BizID][s.Version] = s
}

// Versions 返回某业务标识下可用版本，按版本号升序。
func Versions(bizID string) ([]string, error) {
	versions, ok := store[bizID]
	if !ok {
		return nil, ErrNotFound
	}
	out := make([]string, 0, len(versions))
	for v := range versions {
		out = append(out, v)
	}
	sort.Strings(out)
	return out, nil
}

// Get 按业务标识与版本返回样例；version 为空时返回最新版本。
func Get(bizID, version string) (Sample, error) {
	versions, ok := store[bizID]
	if !ok {
		return Sample{}, ErrNotFound
	}
	if version != "" {
		s, ok := versions[version]
		if !ok {
			return Sample{}, ErrNotFound
		}
		return s, nil
	}
	latest := ""
	for v := range versions {
		if latest == "" || compareVersion(v, latest) > 0 {
			latest = v
		}
	}
	return versions[latest], nil
}

// compareVersion 比较两段点分数字版本号，返回 -1/0/1。
func compareVersion(a, b string) int {
	pa := splitVersion(a)
	pb := splitVersion(b)
	for i := 0; i < len(pa) || i < len(pb); i++ {
		na, nb := 0, 0
		if i < len(pa) {
			na = pa[i]
		}
		if i < len(pb) {
			nb = pb[i]
		}
		if na != nb {
			if na < nb {
				return -1
			}
			return 1
		}
	}
	return 0
}

func splitVersion(v string) []int {
	parts := []int{}
	cur := 0
	hasDigit := false
	flush := func() {
		if hasDigit {
			parts = append(parts, cur)
		}
		cur, hasDigit = 0, false
	}
	for _, c := range v {
		if c >= '0' && c <= '9' {
			cur = cur*10 + int(c-'0')
			hasDigit = true
			continue
		}
		flush()
	}
	flush()
	return parts
}
