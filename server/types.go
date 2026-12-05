package main

import (
	"fmt"
	"sort"
)

// FieldMeta describes one form field from the immutable field catalog.
type FieldMeta struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Type     string `json:"type"`
	Required bool   `json:"required"`
}

// Group is an ordered, named collection of field IDs.
type Group struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	FieldIDs []string `json:"fieldIds"`
}

// DeviceLayout is the full layout for one device breakpoint.
// Every catalog field must appear exactly once, either inside a
// group (visible) or in HiddenIDs (recoverable, not rendered).
type DeviceLayout struct {
	Device    string   `json:"device"`
	Groups    []Group  `json:"groups"`
	HiddenIDs []string `json:"hiddenIds"`
}

// LayoutDoc is the versioned, server-stored document.
type LayoutDoc struct {
	Rev     int64                   `json:"rev"`
	Devices map[string]DeviceLayout `json:"devices"`
}

// Envelope wraps every JSON response. LatencyMS reports the
// simulated server delay so the page can display/comparison it.
type Envelope struct {
	Version   string      `json:"version"`
	OK        bool        `json:"ok"`
	Error     string      `json:"error,omitempty"`
	LatencyMS int64       `json:"latencyMs"`
	Data      interface{} `json:"data,omitempty"`
}

const apiVersion = "v1"

var devices = []string{"desktop", "tablet", "mobile"}

func isDevice(d string) bool {
	for _, x := range devices {
		if x == d {
			return true
		}
	}
	return false
}

func seedFields() []FieldMeta {
	return []FieldMeta{
		{ID: "fullName", Label: "姓名", Type: "text", Required: true},
		{ID: "email", Label: "邮箱", Type: "email", Required: true},
		{ID: "phone", Label: "电话", Type: "tel", Required: false},
		{ID: "company", Label: "公司", Type: "text", Required: false},
		{ID: "address", Label: "地址", Type: "text", Required: true},
		{ID: "notes", Label: "备注", Type: "textarea", Required: false},
	}
}

func seedDoc() LayoutDoc {
	grp := func(id, title string, ids ...string) Group {
		return Group{ID: id, Title: title, FieldIDs: append([]string(nil), ids...)}
	}
	return LayoutDoc{
		Rev: 1,
		Devices: map[string]DeviceLayout{
			"desktop": {
				Device: "desktop",
				Groups: []Group{
					grp("g-identity", "身份信息", "fullName", "email", "phone", "company"),
					grp("g-delivery", "配送信息", "address", "notes"),
				},
			},
			"tablet": {
				Device: "tablet",
				Groups: []Group{
					grp("g-identity", "身份信息", "fullName", "email", "phone"),
					grp("g-delivery", "配送信息", "address", "notes"),
				},
				HiddenIDs: []string{"company"},
			},
			"mobile": {
				Device: "mobile",
				Groups: []Group{
					grp("g-identity", "联系信息", "fullName", "email"),
					grp("g-delivery", "收货信息", "address", "phone", "notes"),
				},
				HiddenIDs: []string{"company"},
			},
		},
	}
}

// validateLayout checks that every catalog field appears exactly
// once across groups and the hidden list, with no unknown IDs.
func validateLayout(l DeviceLayout, catalog []FieldMeta) error {
	if !isDevice(l.Device) {
		return fmt.Errorf("unknown device %q", l.Device)
	}
	known := map[string]bool{}
	for _, f := range catalog {
		known[f.ID] = true
	}
	seen := map[string]int{}
	groupIDs := map[string]bool{}
	for gi, g := range l.Groups {
		if g.ID == "" {
			return fmt.Errorf("group %d has empty id", gi)
		}
		if groupIDs[g.ID] {
			return fmt.Errorf("duplicate group id %q", g.ID)
		}
		groupIDs[g.ID] = true
		for _, fid := range g.FieldIDs {
			if !known[fid] {
				return fmt.Errorf("unknown field %q", fid)
			}
			seen[fid]++
		}
	}
	for _, fid := range l.HiddenIDs {
		if !known[fid] {
			return fmt.Errorf("unknown field %q", fid)
		}
		seen[fid]++
	}
	if len(seen) != len(catalog) {
		var missing []string
		for _, f := range catalog {
			if seen[f.ID] == 0 {
				missing = append(missing, f.ID)
			}
		}
		sort.Strings(missing)
		return fmt.Errorf("layout is missing fields: %v", missing)
	}
	for fid, n := range seen {
		if n != 1 {
			return fmt.Errorf("field %q appears %d times", fid, n)
		}
	}
	return nil
}

// cloneLayout returns a deep copy so callers cannot mutate the store.
func cloneLayout(l DeviceLayout) DeviceLayout {
	out := DeviceLayout{Device: l.Device, HiddenIDs: append([]string(nil), l.HiddenIDs...)}
	out.Groups = make([]Group, len(l.Groups))
	for i, g := range l.Groups {
		out.Groups[i] = Group{
			ID:       g.ID,
			Title:    g.Title,
			FieldIDs: append([]string(nil), g.FieldIDs...),
		}
	}
	return out
}

func cloneDoc(d LayoutDoc) LayoutDoc {
	out := LayoutDoc{Rev: d.Rev, Devices: map[string]DeviceLayout{}}
	for k, v := range d.Devices {
		out.Devices[k] = cloneLayout(v)
	}
	return out
}
