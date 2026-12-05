package review

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

func sameStringSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	x := append([]string(nil), a...)
	y := append([]string(nil), b...)
	sort.Strings(x)
	sort.Strings(y)
	for i := range x {
		if x[i] != y[i] {
			return false
		}
	}
	return true
}

func sameFloatPtr(a, b *float64) bool {
	if (a == nil) != (b == nil) {
		return false
	}
	if a == nil {
		return true
	}
	return *a == *b
}

func joinOrAny(v []string) string {
	if len(v) == 0 {
		return "全部"
	}
	return strings.Join(v, ", ")
}

func blankOrAny(v string) string {
	if strings.TrimSpace(v) == "" {
		return "不限"
	}
	return v
}

func floatOrAny(v *float64) string {
	if v == nil {
		return "不限"
	}
	return strconv.FormatFloat(*v, 'f', -1, 64)
}

// canonicalFilter 生成条件的稳定序列化文本，用于版本核对哈希。
func canonicalFilter(f Filter) string {
	statuses := append([]string(nil), f.Statuses...)
	sort.Strings(statuses)
	score := ""
	if f.MinScore != nil {
		score = strconv.FormatFloat(*f.MinScore, 'f', -1, 64)
	}
	return strings.Join([]string{
		strings.Join(statuses, "|"),
		f.Reviewer,
		f.Keyword,
		score,
	}, "\x00")
}

// resultHash 让结果与文档版本、条件、命中集合强绑定，可据此核对归属。
func resultHash(docID string, version int64, f Filter, matchedIDs []string) string {
	ids := append([]string(nil), matchedIDs...)
	sort.Strings(ids)
	raw, _ := json.Marshal([]string{
		docID,
		strconv.FormatInt(version, 10),
		canonicalFilter(f),
		strings.Join(ids, "|"),
	})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:12])
}

func shortID(prefix string) string {
	sum := sha256.Sum256([]byte(strconv.FormatInt(idCounter.Add(1), 10) + ":" + strconv.FormatInt(nowMs(), 10)))
	return fmt.Sprintf("%s_%s", prefix, hex.EncodeToString(sum[:6]))
}
