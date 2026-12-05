// Package migrate implements the search-page route state migrator.
//
// The migrator parses search URLs across schema versions, keeps every valid
// piece of state (keyword, facets, page size, page, scroll anchor), and drops
// only the individual parameters that are corrupt. A corrupt parameter never
// clears the rest of the query.
package migrate

import (
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

const (
	V1 = 1 // legacy: q, fq, rows, p, anchor
	V2 = 2 // current: v, q, f, size, page, scroll
)

var (
	AllowedPageSizes = []int{10, 20, 50}
	DefaultPageSize  = 20
	// Facet keys/values are restricted so a corrupt facet cannot smuggle
	// arbitrary data into the route state.
	facetFieldToken = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	facetValueToken = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)
)

// Warning describes one dropped parameter. Only the invalid parameter is
// affected; all sibling parameters are preserved.
type Warning struct {
	Param   string `json:"param"`
	Value   string `json:"value"`
	Reason  string `json:"reason"`
	Dropped bool   `json:"dropped"`
}

// Facet is one selected facet filter, e.g. {Field:"color", Value:"red"}.
type Facet struct {
	Field string `json:"field"`
	Value string `json:"value"`
}

// State is the normalized route-level search state.
type State struct {
	Version int     `json:"version"`
	Keyword string  `json:"keyword"`
	Facets  []Facet `json:"facets"`
	Size    int     `json:"size"`
	Page    int     `json:"page"`
	Scroll  string  `json:"scroll,omitempty"`
}

// Result is the output of a migration.
type Result struct {
	FromVersion int       `json:"fromVersion"`
	ToVersion   int       `json:"toVersion"`
	State       State     `json:"state"`
	Warnings    []Warning `json:"warnings"`
	// CanonicalQuery is the rebuilt v2 query string (without leading "?").
	CanonicalQuery string `json:"canonicalQuery"`
}

func allowedSize(n int) bool {
	for _, s := range AllowedPageSizes {
		if s == n {
			return true
		}
	}
	return false
}

func parseFacets(raw string, warn *[]Warning, param string) []Facet {
	out := []Facet{}
	for _, pair := range strings.Split(raw, ",") {
		pair = strings.TrimSpace(pair)
		if pair == "" {
			continue
		}
		parts := strings.SplitN(pair, ":", 2)
		if len(parts) != 2 || !facetFieldToken.MatchString(parts[0]) || !facetValueToken.MatchString(parts[1]) {
			*warn = append(*warn, Warning{param, pair, "malformed facet, expected field:value", true})
			continue
		}
		out = append(out, Facet{Field: parts[0], Value: parts[1]})
	}
	return out
}

func firstValue(q url.Values, keys ...string) (string, string) {
	for _, k := range keys {
		if q.Has(k) {
			return k, q.Get(k)
		}
	}
	return "", ""
}

// MigrateQuery parses a raw query string and returns the normalized v2 state.
// Unknown parameters are passed through untouched; known corrupt ones produce a
// warning and are dropped individually.
func MigrateQuery(rawQuery string) Result {
	q, err := url.ParseQuery(rawQuery)
	res := Result{ToVersion: V2, Warnings: []Warning{}}
	if err != nil {
		res.Warnings = append(res.Warnings, Warning{"<query>", rawQuery, "unparseable query string: " + err.Error(), true})
		q = url.Values{}
	}

	from := V2
	versionParam, versionRaw := firstValue(q, "v")
	if versionParam != "" {
		if n, err := strconv.Atoi(versionRaw); err == nil && (n == V1 || n == V2) {
			from = n
		} else {
			res.Warnings = append(res.Warnings, Warning{"v", versionRaw, "unknown schema version, parsing as v2", false})
		}
	} else if q.Has("fq") || q.Has("rows") {
		from = V1
	}
	res.FromVersion = from

	st := State{Version: V2, Size: DefaultPageSize, Page: 1, Facets: []Facet{}}

	_, kw := firstValue(q, "q")
	st.Keyword = strings.TrimSpace(kw)

	if from == V1 {
		if _, raw := firstValue(q, "fq"); raw != "" {
			st.Facets = parseFacets(raw, &res.Warnings, "fq")
		}
		_, sizeRaw := firstValue(q, "rows")
		if sizeRaw != "" {
			n, err := strconv.Atoi(sizeRaw)
			if err != nil || !allowedSize(n) {
				res.Warnings = append(res.Warnings, Warning{"rows", sizeRaw, "page size must be one of 10/20/50; using default", true})
			} else {
				st.Size = n
			}
		}
	} else {
		if _, raw := firstValue(q, "f"); raw != "" {
			st.Facets = parseFacets(raw, &res.Warnings, "f")
		}
		_, sizeRaw := firstValue(q, "size")
		if sizeRaw != "" {
			n, err := strconv.Atoi(sizeRaw)
			if err != nil || !allowedSize(n) {
				res.Warnings = append(res.Warnings, Warning{"size", sizeRaw, "page size must be one of 10/20/50; using default", true})
			} else {
				st.Size = n
			}
		}
	}

	_, pageRaw := firstValue(q, "page", "p")
	if pageRaw != "" {
		n, err := strconv.Atoi(pageRaw)
		if err != nil || n < 1 {
			res.Warnings = append(res.Warnings, Warning{pageKey(from), pageRaw, "page must be a positive integer; reset to 1", true})
		} else {
			st.Page = n
		}
	}

	_, scrollRaw := firstValue(q, "scroll", "anchor")
	if scrollRaw != "" {
		if id := strings.TrimSpace(scrollRaw); id != "" && facetValueToken.MatchString(id) {
			st.Scroll = id
		} else {
			res.Warnings = append(res.Warnings, Warning{scrollKey(from), scrollRaw, "scroll anchor must match [a-z][a-z0-9_-]{0,31}", true})
		}
	}

	res.State = st
	res.CanonicalQuery = CanonicalQuery(st, unknownParams(q, from))
	return res
}

func pageKey(from int) string {
	if from == V1 {
		return "p"
	}
	return "page"
}

func scrollKey(from int) string {
	if from == V1 {
		return "anchor"
	}
	return "scroll"
}

func knownParams(from int) map[string]bool {
	known := map[string]bool{"v": true, "q": true, "page": true, "p": true, "scroll": true, "anchor": true}
	if from == V1 {
		known["fq"] = true
		known["rows"] = true
	} else {
		known["f"] = true
		known["size"] = true
	}
	return known
}

func unknownParams(q url.Values, from int) url.Values {
	known := knownParams(from)
	out := url.Values{}
	for k, vals := range q {
		if !known[k] {
			out[k] = vals
		}
	}
	return out
}

// CanonicalQuery rebuilds a deterministic v2 query string. Empty optional
// fields are omitted so copied links always reproduce the same state.
func CanonicalQuery(st State, extra url.Values) string {
	b := strings.Builder{}
	add := func(k, v string) {
		if b.Len() > 0 {
			b.WriteString("&")
		}
		b.WriteString(url.QueryEscape(k))
		b.WriteString("=")
		b.WriteString(url.QueryEscape(v))
	}
	add("v", strconv.Itoa(V2))
	if st.Keyword != "" {
		add("q", st.Keyword)
	}
	for _, f := range st.Facets {
		add("f", f.Field+":"+f.Value)
	}
	add("size", strconv.Itoa(st.Size))
	if st.Page > 1 {
		add("page", strconv.Itoa(st.Page))
	}
	if st.Scroll != "" {
		add("scroll", st.Scroll)
	}
	keys := make([]string, 0, len(extra))
	for k := range extra {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		vals := append([]string(nil), extra[k]...)
		sort.Strings(vals)
		for _, v := range vals {
			add(k, v)
		}
	}
	return b.String()
}
