package rework

import (
	"errors"
	"time"
)

// RestoreCheckpoint archives the current result bundle before moving the
// checkpoint pointer. Confirmed current selections are preserved and are
// never reverse-overwritten by an older checkpoint.
func (s *Service) RestoreCheckpoint(checkpointID string) (RestoreResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var target *Checkpoint
	for i := range s.state.Checkpoints {
		if s.state.Checkpoints[i].ID == checkpointID {
			target = &s.state.Checkpoints[i]
			break
		}
	}
	if target == nil {
		return RestoreResult{}, ErrCheckpointNotFound
	}

	sourceID := s.state.CheckpointID
	archive := Archive{
		ID:                 s.nextID("arc"),
		ObjectID:           s.state.ObjectID,
		Reason:             "restore-historical-checkpoint",
		SourceCheckpointID: sourceID,
		TargetCheckpointID: target.ID,
		ArchivedAt:         time.Now().UTC(),
		Version:            s.state.Version,
		Selections:         cloneSelections(s.state.Selections),
		Events:             append([]Event(nil), s.state.Events...),
	}
	s.state.Archives = append(s.state.Archives, archive)

	preserved := []string{}
	restoredKeys := []string{}
	next := cloneSelections(target.Selections)
	for _, current := range s.state.Selections {
		if current.Status != "confirmed" {
			continue
		}
		replaced := false
		for i := range next {
			if next[i].Key == current.Key {
				next[i] = cloneSelection(current)
				replaced = true
				break
			}
		}
		if !replaced {
			next = append(next, cloneSelection(current))
		}
		preserved = append(preserved, current.Key)
	}
	for _, sel := range next {
		if sel.Status != "confirmed" || !containsString(preserved, sel.Key) {
			restoredKeys = append(restoredKeys, sel.Key)
		}
	}

	s.state.Selections = next
	s.state.CheckpointID = target.ID
	s.state.Version++
	s.addEventLocked("checkpoint-restored",
		"返回历史检查点 "+target.ID+"；旧结果已归档 "+archive.ID+"；保留已确认选择："+joinKeys(preserved),
		"checkpoint-panel", "")
	s.recomputeBasisLocked()

	return RestoreResult{
		State:                  cloneState(s.state),
		ArchiveID:              archive.ID,
		TargetCheckpointID:     target.ID,
		PreservedConfirmedKeys: preserved,
		RestoredKeys:           restoredKeys,
		ArchivedOldResult:      true,
	}, nil
}

// ConfirmSelection locks a draft selection. Confirmation is idempotent.
func (s *Service) ConfirmSelection(key string, req ConfirmRequest) (State, Selection, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx := s.findSelection(key)
	if idx < 0 {
		return State{}, Selection{}, ErrSelectionNotFound
	}
	sel := &s.state.Selections[idx]
	if sel.Status == "confirmed" {
		return cloneState(s.state), cloneSelection(*sel), nil
	}
	if req.Value != "" {
		sel.Value = req.Value
	}
	if req.SurfaceID != "" {
		sel.SurfaceID = req.SurfaceID
	}
	now := time.Now().UTC()
	sel.Status = "confirmed"
	sel.ConfirmedAt = &now
	sel.Revision++
	sel.UpdatedAt = now
	s.state.Version++
	s.addEventLocked("selection-confirmed", "已确认选择 "+key+"，后续历史回退不能改写", req.SurfaceID, "")
	s.recomputeBasisLocked()
	return cloneState(s.state), cloneSelection(*sel), nil
}

func cloneSelections(in []Selection) []Selection {
	out := make([]Selection, 0, len(in))
	for _, sel := range in {
		out = append(out, cloneSelection(sel))
	}
	return out
}

func cloneSelection(in Selection) Selection {
	out := in
	if in.ConfirmedAt != nil {
		t := *in.ConfirmedAt
		out.ConfirmedAt = &t
	}
	return out
}

func containsString(items []string, want string) bool {
	for _, item := range items {
		if item == want {
			return true
		}
	}
	return false
}

func joinKeys(keys []string) string {
	if len(keys) == 0 {
		return "无"
	}
	out := ""
	for i, key := range keys {
		if i > 0 {
			out += "、"
		}
		out += key
	}
	return out
}

// IsConfirmedImmutable is a small helper used by HTTP tests/documentation.
func IsConfirmedImmutable(err error) bool { return errors.Is(err, ErrConfirmedImmutable) }
