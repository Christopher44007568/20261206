package formdraft

import "time"

func ts(sec int) time.Time {
	return time.Date(2026, 12, 6, 10, 0, sec, 0, time.UTC)
}

func field(id, name, value, source string, when time.Time) Field {
	return Field{ID: id, Name: name, Value: value, Source: source, SourceTime: when}
}

func mustField(t lookupT, draft Draft, id string) Field {
	t.Helper()
	f, ok := draft.FieldMap()[id]
	if !ok {
		t.Fatalf("field %s not found in draft %s", id, draft.Version)
	}
	return f
}

type lookupT interface {
	Helper()
	Fatalf(format string, args ...any)
}
