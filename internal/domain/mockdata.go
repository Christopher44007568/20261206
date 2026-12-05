package domain

import "time"

var mockEpoch = time.Date(2026, 12, 6, 1, 0, 0, 0, time.UTC)

// MockDrafts returns a fixed, reproducible set of draft versions. Every value
// and timestamp are hard-coded so a timeout always exposes the exact payload
// a caller should have received, instead of chasing random fixtures.
func MockDrafts() (string, []Draft) {
	currentID := "draft-v3"
	drafts := []Draft{
		{
			ID: "draft-v1", Version: 1, UpdatedAt: mockEpoch,
			Fields: map[string]Field{
				"title":       {Key: "title", Label: "Title", Value: "Alpha Launch Plan", Presence: PresencePresent},
				"owner":       {Key: "owner", Label: "Owner", Value: "alice", Presence: PresencePresent},
				"budget":      {Key: "budget", Label: "Budget", Value: "10000", Presence: PresencePresent},
				"region":      {Key: "region", Label: "Region", Value: "cn-north", Presence: PresencePresent},
				"description": {Key: "description", Label: "Description", Value: "first pass outline", Presence: PresencePresent},
				"tags":        {Key: "tags", Label: "Tags", Value: "plan,q4", Presence: PresencePresent},
			},
		},
		{
			ID: "draft-v2", Version: 2, UpdatedAt: mockEpoch.Add(time.Hour),
			Fields: map[string]Field{
				"title":       {Key: "title", Label: "Title", Value: "Alpha Launch Plan", Presence: PresencePresent},
				"owner":       {Key: "owner", Label: "Owner", Value: "alice", Presence: PresencePresent},
				"budget":      {Key: "budget", Label: "Budget", Value: "12500", Presence: PresencePresent},
				"region":      {Key: "region", Label: "Region", Value: "cn-east", Presence: PresencePresent},
				"description": {Key: "description", Label: "Description", Value: "", Presence: PresenceCleared},
				"tags":        {Key: "tags", Label: "Tags", Value: "plan,q4,alpha", Presence: PresencePresent},
				"rollout":     {Key: "rollout", Label: "Rollout Window", Value: "2027-01", Presence: PresencePresent},
			},
		},
		{
			ID: "draft-v3", Version: 3, UpdatedAt: mockEpoch.Add(2 * time.Hour),
			Fields: map[string]Field{
				"title":       {Key: "title", Label: "Title", Value: "Alpha Go-Live Plan", Presence: PresencePresent},
				"owner":       {Key: "owner", Label: "Owner", Value: "bob", Presence: PresencePresent},
				"budget":      {Key: "budget", Label: "Budget", Value: "12500", Presence: PresencePresent},
				"region":      {Key: "region", Label: "Region", Value: "cn-east", Presence: PresencePresent},
				"description": {Key: "description", Label: "Description", Value: "", Presence: PresenceCleared},
				"tags":        {Key: "tags", Label: "Tags", Value: "plan,q4", Presence: PresencePresent},
				// rollout is absent here: the current draft never had it.
				// legacyCode exists in v1/v2 and was deliberately deleted.
				"legacyCode": {Key: "legacyCode", Label: "Legacy Code", Value: "", Presence: PresenceTombstone},
			},
		},
		{
			ID: "draft-v4-shadow", Version: 4, UpdatedAt: mockEpoch.Add(3 * time.Hour),
			Fields: map[string]Field{
				"title":       {Key: "title", Label: "Title", Value: "Alpha Go-Live Plan", Presence: PresencePresent},
				"owner":       {Key: "owner", Label: "Owner", Value: "carol", Presence: PresencePresent},
				"budget":      {Key: "budget", Label: "Budget", Value: "9800", Presence: PresencePresent},
				"region":      {Key: "region", Label: "Region", Value: "cn-east", Presence: PresencePresent},
				"description": {Key: "description", Label: "Description", Value: "shadow rewrite", Presence: PresencePresent},
				"tags":        {Key: "tags", Label: "Tags", Value: "", Presence: PresenceCleared},
				"rollout":     {Key: "rollout", Label: "Rollout Window", Value: "2027-02", Presence: PresencePresent},
				"legacyCode":  {Key: "legacyCode", Label: "Legacy Code", Value: "", Presence: PresenceTombstone},
			},
		},
	}
	return currentID, drafts
}

// MockRecords seeds the multi-version stage with two categories so filtering
// and checkpoint restore can be demonstrated against fixed identifiers.
func MockRecords() []Record {
	return []Record{
		{ID: "rec-001", Category: "onboarding", Payload: map[string]string{"name": "Ada", "city": "Shanghai"}, Status: StatusUnconfirmed},
		{ID: "rec-002", Category: "onboarding", Payload: map[string]string{"name": "Lin", "city": "Beijing"}, Status: StatusUnconfirmed},
		{ID: "rec-003", Category: "migration", Payload: map[string]string{"name": "Mina", "city": "Shenzhen"}, Status: StatusUnconfirmed},
		{ID: "rec-004", Category: "migration", Payload: map[string]string{"name": "Owen", "city": "Hangzhou"}, Status: StatusUnconfirmed},
	}
}

// MockReceipt maps a record id to a predictable receipt decision. The same
// id always produces the same receipt id and outcome.
func MockReceipt(recordID string) (receiptID string, accepted bool, reason string) {
	accepted = recordID != "rec-003"
	receiptID = "rcpt-" + recordID[4:]
	if !accepted {
		reason = "mock rejection: payload schema out of date"
	}
	return receiptID, accepted, reason
}
