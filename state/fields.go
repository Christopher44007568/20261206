package state

import (
	"encoding/json"
	"strconv"
	"strings"
)

// helpers receive callbacks so the caller decides how to record outcomes.
type autoFn func(path string)
type manualFn func(path, reason string, raw json.RawMessage)
type corruptFn func(path, reason string, raw json.RawMessage)

// migrateFilter parses the legacy "field:value" query string. Tokens that
// parse become structured filters (auto); anything else is kept raw for
// manual export instead of being dropped.
func migrateFilter(raw json.RawMessage, next *Doc, auto autoFn, manual manualFn) {
	if len(raw) == 0 {
		return
	}
	var query string
	if err := json.Unmarshal(raw, &query); err != nil {
		manual("/filter", "filter is not a string: "+err.Error(), raw)
		return
	}
	if strings.TrimSpace(query) == "" {
		auto("/filter") // empty filter trivially maps to an empty list
		return
	}
	var bad []string
	for _, tok := range strings.Fields(query) {
		field, value, ok := strings.Cut(tok, ":")
		if !ok || field == "" || value == "" {
			bad = append(bad, tok)
			continue
		}
		next.Filters = append(next.Filters, Filter{Field: field, Op: "eq", Value: value})
	}
	auto("/filter")
	if len(bad) > 0 {
		rawFrag, _ := json.Marshal(strings.Join(bad, " "))
		manual("/filter", "unparseable filter fragments kept for manual export", rawFrag)
	}
}

// migrateSort converts the legacy comma-separated sort string ("-created,
// title") into structured sort keys, preserving the declared order.
func migrateSort(raw json.RawMessage, next *Doc, auto autoFn, corrupt corruptFn) {
	if len(raw) == 0 {
		return
	}
	var spec string
	if err := json.Unmarshal(raw, &spec); err != nil {
		corrupt("/sort", "sort is not a string: "+err.Error(), raw)
		return
	}
	if strings.TrimSpace(spec) == "" {
		auto("/sort")
		return
	}
	for _, seg := range strings.Split(spec, ",") {
		seg = strings.TrimSpace(seg)
		if seg == "" {
			continue
		}
		key := SortKey{Key: seg, Order: "asc"}
		if strings.HasPrefix(seg, "-") {
			key = SortKey{Key: strings.TrimPrefix(seg, "-"), Order: "desc"}
		}
		if key.Key == "" {
			corrupt("/sort", "empty sort key in "+strconv.Quote(spec), raw)
			return
		}
		next.Sort = append(next.Sort, key)
	}
	auto("/sort")
}

// migrateDraft lifts the single legacy draft object into the v2 drafts
// list. A non-object draft is corrupt and preserved verbatim.
func migrateDraft(raw json.RawMessage, next *Doc, auto autoFn, corrupt corruptFn) {
	if len(raw) == 0 || string(raw) == "null" {
		return
	}
	var legacy struct {
		Title   json.RawMessage `json:"title"`
		Body    json.RawMessage `json:"body"`
		Updated json.RawMessage `json:"updated"`
	}
	if err := json.Unmarshal(raw, &legacy); err != nil {
		corrupt("/draft", "draft is not an object: "+err.Error(), raw)
		return
	}
	d := Draft{ID: "draft-1"}
	if err := json.Unmarshal(legacy.Title, &d.Title); err != nil && len(legacy.Title) > 0 {
		corrupt("/draft/title", "title is not a string", legacy.Title)
	}
	if err := json.Unmarshal(legacy.Body, &d.Body); err != nil && len(legacy.Body) > 0 {
		corrupt("/draft/body", "body is not a string", legacy.Body)
	}
	if len(legacy.Updated) > 0 {
		if err := json.Unmarshal(legacy.Updated, &d.UpdatedAt); err != nil {
			corrupt("/draft/updated", "updated is not a number", legacy.Updated)
		}
	}
	next.Drafts = append(next.Drafts, d)
	auto("/draft")
}

// migrateUI maps known legacy ui keys to v2 prefs. Unknown ui keys are
// preserved under their full path so no preference is silently lost.
func migrateUI(raw json.RawMessage, next *Doc, auto autoFn, corrupt corruptFn) {
	if len(raw) == 0 {
		return
	}
	var ui map[string]json.RawMessage
	if err := json.Unmarshal(raw, &ui); err != nil {
		corrupt("/ui", "ui is not an object: "+err.Error(), raw)
		return
	}
	if v, ok := ui["sidebar"]; ok {
		var visible bool
		if err := json.Unmarshal(v, &visible); err != nil {
			corrupt("/ui/sidebar", "sidebar is not a bool", v)
		} else {
			next.Prefs.SidebarVisible = &visible
			auto("/ui/sidebar")
		}
	}
	if v, ok := ui["density"]; ok {
		var density string
		if err := json.Unmarshal(v, &density); err != nil {
			corrupt("/ui/density", "density is not a string", v)
		} else {
			next.Prefs.Density = density
			auto("/ui/density")
		}
	}
	for key, val := range ui {
		if !v1UIKeys[key] {
			if next.Preserved.Unknown == nil {
				next.Preserved.Unknown = map[string]json.RawMessage{}
			}
			next.Preserved.Unknown["/ui/"+key] = val
		}
	}
}
