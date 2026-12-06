package version

import (
	"fmt"
	"strconv"
	"strings"
)

type parsed struct {
	core []int
	pre  string
}

func parse(raw string) (parsed, error) {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(strings.TrimPrefix(s, "v"), "V")
	if s == "" {
		return parsed{}, fmt.Errorf("empty version")
	}
	if i := strings.IndexByte(s, '+'); i >= 0 {
		s = s[:i]
	}
	core, pre := s, ""
	if i := strings.IndexByte(s, '-'); i >= 0 {
		core, pre = s[:i], s[i+1:]
	}
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return parsed{}, fmt.Errorf("version %q must have major.minor.patch", raw)
	}
	out := parsed{core: make([]int, 3), pre: pre}
	for i, part := range parts {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return parsed{}, fmt.Errorf("invalid version segment %q", part)
		}
		out.core[i] = n
	}
	return out, nil
}

// Compare returns -1, 0, or 1 when left is older, equal, or newer than right.
func Compare(left, right string) (int, error) {
	a, err := parse(left)
	if err != nil {
		return 0, err
	}
	b, err := parse(right)
	if err != nil {
		return 0, err
	}
	for i := range a.core {
		if a.core[i] < b.core[i] {
			return -1, nil
		}
		if a.core[i] > b.core[i] {
			return 1, nil
		}
	}
	return comparePre(a.pre, b.pre), nil
}

func comparePre(left, right string) int {
	if left == "" && right == "" {
		return 0
	}
	if left == "" {
		return 1
	}
	if right == "" {
		return -1
	}
	a, b := strings.Split(left, "."), strings.Split(right, ".")
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] == b[i] {
			continue
		}
		an, aerr := strconv.Atoi(a[i])
		bn, berr := strconv.Atoi(b[i])
		switch {
		case aerr == nil && berr == nil:
			if an < bn {
				return -1
			}
			return 1
		case aerr == nil:
			return -1
		case berr == nil:
			return 1
		default:
			if a[i] < b[i] {
				return -1
			}
			return 1
		}
	}
	switch {
	case len(a) < len(b):
		return -1
	case len(a) > len(b):
		return 1
	default:
		return 0
	}
}

// Satisfies reports whether candidate meets the supported npm-style range.
func Satisfies(candidate, constraint string) bool {
	ok, err := satisfies(candidate, constraint)
	return err == nil && ok
}

func satisfies(candidate, constraint string) (bool, error) {
	for _, branch := range strings.Split(constraint, "||") {
		ok, err := satisfiesBranch(candidate, strings.TrimSpace(branch))
		if err != nil {
			return false, err
		}
		if ok {
			return true, nil
		}
	}
	return false, nil
}

func satisfiesBranch(candidate, constraint string) (bool, error) {
	cv, err := parse(candidate)
	if err != nil {
		return false, err
	}
	normalized := strings.ReplaceAll(constraint, ",", " ")
	tokens := strings.Fields(normalized)
	if len(tokens) == 0 || normalized == "*" {
		return true, nil
	}
	for _, token := range tokens {
		ok, err := satisfiesToken(cv, token)
		if err != nil {
			return false, err
		}
		if !ok {
			return false, nil
		}
	}
	return true, nil
}

func satisfiesToken(candidate parsed, token string) (bool, error) {
	if token == "*" || token == "x" || token == "X" {
		return true, nil
	}
	op := ""
	for _, prefix := range []string{">=", "<=", ">", "<", "=", "^", "~"} {
		if strings.HasPrefix(token, prefix) {
			op, token = prefix, strings.TrimSpace(strings.TrimPrefix(token, prefix))
			break
		}
	}
	base, err := parseSimpleRange(token)
	if err != nil {
		return false, err
	}
	cmp, err := Compare(formatParsed(candidate), formatParsed(base))
	if err != nil {
		return false, err
	}
	switch op {
	case "=":
		return cmp == 0, nil
	case ">=":
		return cmp >= 0, nil
	case "<=":
		return cmp <= 0, nil
	case ">":
		return cmp > 0, nil
	case "<":
		return cmp < 0, nil
	case "~":
		return cmp >= 0 && compareCore(candidateCore(candidate), upperFor(base, "minor")) < 0, nil
	case "^":
		return cmp >= 0 && compareCore(candidateCore(candidate), upperFor(base, caretLevel(base))) < 0, nil
	default:
		return cmp == 0, nil
	}
}

func parseSimpleRange(raw string) (parsed, error) {
	raw = strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(raw), "v"), "V")
	parts := strings.Split(strings.Split(raw, "-")[0], ".")
	if len(parts) > 3 {
		return parsed{}, fmt.Errorf("invalid range %q", raw)
	}
	for len(parts) < 3 {
		parts = append(parts, "0")
	}
	for i, part := range parts {
		if part == "x" || part == "X" || part == "*" {
			parts[i] = "0"
		}
	}
	return parse(strings.Join(parts, "."))
}

func candidateCore(v parsed) [3]int {
	return [3]int{v.core[0], v.core[1], v.core[2]}
}

func compareCore(left, right [3]int) int {
	for i := range left {
		if left[i] < right[i] {
			return -1
		}
		if left[i] > right[i] {
			return 1
		}
	}
	return 0
}

func caretLevel(v parsed) string {
	if v.core[0] > 0 {
		return "major"
	}
	if v.core[1] > 0 {
		return "minor"
	}
	return "patch"
}

func upperFor(v parsed, level string) [3]int {
	switch level {
	case "major":
		return [3]int{v.core[0] + 1, 0, 0}
	case "minor":
		return [3]int{v.core[0], v.core[1] + 1, 0}
	default:
		return [3]int{v.core[0], v.core[1], v.core[2] + 1}
	}
}

func formatParsed(v parsed) string {
	return fmt.Sprintf("%d.%d.%d", v.core[0], v.core[1], v.core[2])
}
