package session

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

const (
	DefaultDuration    = 2 * time.Minute
	DefaultWarningLead = 30 * time.Second
	DefaultSessionID   = "demo-session"
)

var (
	ErrNotFound        = errors.New("session not found")
	ErrVersionConflict = errors.New("session version conflict")
	ErrIllegalAction   = errors.New("illegal session action")
)

type Clock func() time.Time

type Service struct {
	mu       sync.Mutex
	now      Clock
	sessions map[string]*sessionState
}

type sessionState struct {
	id                string
	version           int64
	createdAt         time.Time
	expiresAt         time.Time
	duration          time.Duration
	warningLead       time.Duration
	signedOut         bool
	updatedAt         time.Time
	lastAction        string
	lastActionAt      time.Time
	parentVersion     int64
	generationCreated time.Time
}

type BootstrapRequest struct {
	SessionID   string
	Duration    time.Duration
	WarningLead time.Duration
}

type ActionResult struct {
	Prompt *Prompt
	Code   string
}

func NewService(clock Clock) *Service {
	if clock == nil {
		clock = time.Now
	}
	return &Service{now: clock, sessions: make(map[string]*sessionState)}
}

func normalizeSessionID(id string) string {
	id = strings.TrimSpace(id)
	if id == "" {
		return DefaultSessionID
	}
	if len(id) > 128 {
		id = id[:128]
	}
	return id
}

func normalizeBootstrap(req BootstrapRequest) (BootstrapRequest, error) {
	req.SessionID = normalizeSessionID(req.SessionID)
	if req.Duration <= 0 {
		req.Duration = DefaultDuration
	}
	if req.WarningLead <= 0 {
		req.WarningLead = DefaultWarningLead
	}
	if req.WarningLead > req.Duration {
		req.WarningLead = req.Duration / 4
		if req.WarningLead <= 0 {
			req.WarningLead = time.Second
		}
	}
	if req.Duration > 24*time.Hour {
		return req, fmt.Errorf("duration exceeds 24h")
	}
	return req, nil
}

// Bootstrap is idempotent: opening a second tab returns the same session and
// version instead of creating a competing expiry generation.
func (s *Service) Bootstrap(req BootstrapRequest) (*Prompt, error) {
	req, err := normalizeBootstrap(req)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if state, ok := s.sessions[req.SessionID]; ok {
		return s.prompt(state), nil
	}
	now := s.now().UTC()
	state := &sessionState{
		id:                req.SessionID,
		version:           1,
		createdAt:         now,
		expiresAt:         now.Add(req.Duration),
		duration:          req.Duration,
		warningLead:       req.WarningLead,
		updatedAt:         now,
		generationCreated: now,
	}
	s.sessions[req.SessionID] = state
	return s.prompt(state), nil
}

// GetByVersion implements a read keyed by the caller's generation. A stale
// version receives its replacement so the caller can stop the old countdown.
func (s *Service) GetByVersion(sessionID string, version int64) (*Prompt, error) {
	sessionID = normalizeSessionID(sessionID)
	s.mu.Lock()
	defer s.mu.Unlock()
	state, ok := s.sessions[sessionID]
	if !ok {
		return nil, ErrNotFound
	}
	if version > 0 && version != state.version {
		return s.prompt(state), ErrVersionConflict
	}
	return s.prompt(state), nil
}

func (s *Service) Apply(sessionID string, version int64, action string) (*Prompt, string, error) {
	sessionID = normalizeSessionID(sessionID)
	action = strings.ToLower(strings.TrimSpace(action))
	s.mu.Lock()
	defer s.mu.Unlock()

	state, ok := s.sessions[sessionID]
	if !ok {
		return nil, CodeNotFound, ErrNotFound
	}
	if version <= 0 || version != state.version {
		return s.prompt(state), CodeVersionConflict, ErrVersionConflict
	}
	now := s.now().UTC()
	switch action {
	case ActionSync:
		return s.prompt(state), CodeOK, nil
	case ActionExtend:
		if state.signedOut {
			return s.prompt(state), CodeIllegalAction, ErrIllegalAction
		}
		old := state.version
		state.version++
		state.parentVersion = old
		state.expiresAt = now.Add(state.duration)
		state.signedOut = false
		state.lastAction = ActionExtend
		state.lastActionAt = now
		state.updatedAt = now
		state.generationCreated = now
		return s.prompt(state), CodeOK, nil
	case ActionLogout:
		old := state.version
		state.version++
		state.parentVersion = old
		state.signedOut = true
		state.lastAction = ActionLogout
		state.lastActionAt = now
		state.updatedAt = now
		state.generationCreated = now
		return s.prompt(state), CodeOK, nil
	case ActionRestart:
		if !state.signedOut {
			return s.prompt(state), CodeIllegalAction, ErrIllegalAction
		}
		old := state.version
		state.version++
		state.parentVersion = old
		state.expiresAt = now.Add(state.duration)
		state.signedOut = false
		state.lastAction = ActionRestart
		state.lastActionAt = now
		state.updatedAt = now
		state.generationCreated = now
		return s.prompt(state), CodeOK, nil
	default:
		return s.prompt(state), CodeInvalidRequest, fmt.Errorf("unsupported action %q", action)
	}
}

func (s *Service) DebugReset(sessionID string, duration, warningLead time.Duration) (*Prompt, error) {
	req, err := normalizeBootstrap(BootstrapRequest{
		SessionID: sessionID, Duration: duration, WarningLead: warningLead,
	})
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now().UTC()
	// Reset deliberately returns to version 1 so HTTP tests are repeatable.
	state := &sessionState{
		id:                req.SessionID,
		version:           1,
		createdAt:         now,
		expiresAt:         now.Add(req.Duration),
		duration:          req.Duration,
		warningLead:       req.WarningLead,
		updatedAt:         now,
		generationCreated: now,
		lastAction:        "reset",
		lastActionAt:      now,
	}
	s.sessions[req.SessionID] = state
	return s.prompt(state), nil
}

func (s *Service) DebugAdvance(sessionID string, delta time.Duration) (*Prompt, error) {
	sessionID = normalizeSessionID(sessionID)
	s.mu.Lock()
	defer s.mu.Unlock()
	state, ok := s.sessions[sessionID]
	if !ok {
		return nil, ErrNotFound
	}
	state.expiresAt = state.expiresAt.Add(-delta)
	state.updatedAt = s.now().UTC()
	state.lastAction = "debug_advance"
	state.lastActionAt = state.updatedAt
	return s.prompt(state), nil
}

func (s *Service) prompt(state *sessionState) *Prompt {
	now := s.now().UTC()
	remaining := state.expiresAt.Sub(now)
	if remaining < 0 {
		remaining = 0
	}
	stateName := StateActive
	title := "会话保持中"
	message := "所有标签页共用同一个到期版本。"
	switch {
	case state.signedOut:
		stateName = StateSignedOut
		title = "本地会话已注销"
		message = "待执行操作已取消，已保存草稿保持原样。"
	case remaining <= 0:
		stateName = StateExpired
		title = "会话已到期"
		message = "请延长会话或注销本地会话；草稿不会被清空。"
	case remaining <= state.warningLead:
		stateName = StateWarning
		title = "会话即将到期"
		message = fmt.Sprintf("剩余 %s，请选择延长会话或注销本地会话。", formatRemaining(remaining))
	}
	actions := []Action{
		{ID: ActionExtend, Label: "延长会话", Enabled: !state.signedOut, Style: "primary"},
		{ID: ActionLogout, Label: "注销本地会话", Enabled: !state.signedOut, Style: "danger"},
	}
	if state.signedOut {
		actions = append(actions, Action{ID: ActionRestart, Label: "开始新会话", Enabled: true, Style: "secondary"})
	}
	var lastActionUnixMs *int64
	if !state.lastActionAt.IsZero() {
		value := state.lastActionAt.UnixMilli()
		lastActionUnixMs = &value
	}
	p := &Prompt{
		SchemaVersion:   SchemaVersion,
		SessionID:       state.id,
		Version:         state.version,
		Supersedes:      state.parentVersion,
		Generation:      fmt.Sprintf("%s-v%d-%d", state.id, state.version, state.generationCreated.UnixNano()),
		State:           stateName,
		ServerTime:      now,
		ServerNowUnixMs: now.UnixMilli(),
		ExpiresAt:       state.expiresAt,
		ExpiresAtUnixMs: state.expiresAt.UnixMilli(),
		RemainingMs:     remaining.Milliseconds(),
		DurationMs:      state.duration.Milliseconds(),
		WarningAtMs:     state.warningLead.Milliseconds(),
		WarningVisible:  stateName == StateWarning || stateName == StateExpired,
		ExpiredVisible:  stateName == StateExpired,
		Title:           title,
		Message:         message,
		Actions:         actions,
		DraftPolicy: DraftRule{
			StorageKey:    "session-timeout:draft:v1",
			ClearOnLogout: false,
			ClearOnExpiry: false,
			Preserved:     true,
		},
		LastAction:       state.lastAction,
		LastActionUnixMs: lastActionUnixMs,
	}
	return p
}

func formatRemaining(d time.Duration) string {
	seconds := int64((d + time.Second - 1) / time.Second)
	if seconds < 0 {
		seconds = 0
	}
	if seconds >= 3600 {
		return fmt.Sprintf("%d 小时 %d 分", seconds/3600, (seconds%3600)/60)
	}
	if seconds >= 60 {
		return fmt.Sprintf("%d 分 %02d 秒", seconds/60, seconds%60)
	}
	return fmt.Sprintf("%d 秒", seconds)
}
