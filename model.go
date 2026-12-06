package main

import "time"

type ObjectInfo struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Subtitle string   `json:"subtitle"`
	Region   string   `json:"region"`
	Channel  string   `json:"channel"`
	Owner    string   `json:"owner"`
	Tone     string   `json:"tone"`
	Signals  []string `json:"signals"`
}

type ConditionOption struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Hint    string `json:"hint"`
	Value   string `json:"value"`
	Default bool   `json:"default,omitempty"`
}

type ConditionGroup struct {
	Key     string            `json:"key"`
	Label   string            `json:"label"`
	Options []ConditionOption `json:"options"`
}

type Conditions struct {
	Scope     string `json:"scope"`
	Window    string `json:"window"`
	Warehouse string `json:"warehouse"`
}

type BranchInfo struct {
	Key       string `json:"key"`
	Label     string `json:"label"`
	Short     string `json:"short"`
	Method    string `json:"method"`
	Path      string `json:"path"`
	DelayHint int    `json:"delayHint"`
	Tone      string `json:"tone"`
}

type Identity struct {
	TraceID   string `json:"traceId"`
	RequestID string `json:"requestId"`
	AttemptID string `json:"attemptId"`
	Branch    string `json:"branch"`
}

type Trigger struct {
	Kind   string `json:"kind"`
	Label  string `json:"label"`
	Actor  string `json:"actor"`
	Detail string `json:"detail"`
}

type SourceContext struct {
	ObjectID   string     `json:"objectId"`
	ObjectName string     `json:"objectName"`
	Conditions Conditions `json:"conditions"`
	TraceID    string     `json:"traceId"`
	Action     string     `json:"action"`
}

type CancelInfo struct {
	Actor     string    `json:"actor"`
	ActorType string    `json:"actorType"`
	Reason    string    `json:"reason"`
	At        time.Time `json:"at"`
}

type AcceptanceInfo struct {
	Accepted       bool      `json:"accepted"`
	Reason         string    `json:"reason"`
	Version        int       `json:"version"`
	ComparedTo     int       `json:"comparedTo"`
	AcceptanceType string    `json:"acceptanceType"`
	At             time.Time `json:"at"`
}

type RequestEvent struct {
	ID            string          `json:"id"`
	Identity      Identity        `json:"identity"`
	Branch        string          `json:"branch"`
	BranchLabel   string          `json:"branchLabel"`
	Method        string          `json:"method"`
	Path          string          `json:"path"`
	Trigger       Trigger         `json:"trigger"`
	Status        string          `json:"status"`
	StartedAt     time.Time       `json:"startedAt"`
	EndedAt       *time.Time      `json:"endedAt,omitempty"`
	ServerStart   time.Time       `json:"serverStartedAt"`
	ServerEnd     *time.Time      `json:"serverEndedAt,omitempty"`
	Version       int             `json:"version"`
	Generation    int             `json:"generation"`
	ObjectID      string          `json:"objectId"`
	ObjectName    string          `json:"objectName"`
	Conditions    Conditions      `json:"conditions"`
	Source        SourceContext   `json:"source"`
	Cancel        *CancelInfo     `json:"cancel,omitempty"`
	Acceptance    *AcceptanceInfo `json:"acceptance,omitempty"`
	Result        map[string]any  `json:"result,omitempty"`
	HistoryOnly   bool            `json:"historyOnly"`
	DuplicateOf   string          `json:"duplicateOf,omitempty"`
	LateReconcile bool            `json:"lateReconcile,omitempty"`
}

type CancellationReason struct {
	ID          string        `json:"id"`
	Identity    Identity      `json:"identity"`
	Branch      string        `json:"branch"`
	BranchLabel string        `json:"branchLabel"`
	Title       string        `json:"title"`
	Reason      string        `json:"reason"`
	Actor       string        `json:"actor"`
	ActorType   string        `json:"actorType"`
	CreatedAt   time.Time     `json:"createdAt"`
	Status      string        `json:"status"`
	Source      SourceContext `json:"source"`
	TraceID     string        `json:"traceId"`
}

type VersionState struct {
	ServerVersion int    `json:"serverVersion"`
	ClientVersion int    `json:"clientVersion"`
	Relation      string `json:"relation"`
	CheckedAt     string `json:"checkedAt"`
	Message       string `json:"message"`
}

type ReconcileItem struct {
	Identity  Identity `json:"identity"`
	Status    string   `json:"status"`
	Version   int      `json:"version"`
	EndedAt   string   `json:"endedAt,omitempty"`
	Accepted  bool     `json:"accepted"`
	Reason    string   `json:"reason"`
	LateWrite bool     `json:"lateWrite"`
}

type ReconcileResponse struct {
	CheckedAt           string          `json:"checkedAt"`
	ServerVersion       int             `json:"serverVersion"`
	ClientVersion       int             `json:"clientVersion"`
	Relation            string          `json:"relation"`
	Items               []ReconcileItem `json:"items"`
	DuplicateRequestIDs []string        `json:"duplicateRequestIds"`
	IdentityPolicy      string          `json:"identityPolicy"`
	Summary             string          `json:"summary"`
}
