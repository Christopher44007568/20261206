package crossselect

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"
	"time"
)

var fixedRecordFields = []string{
	"id", "title", "category", "status", "updatedAt", "version", "detailRoute", "source",
}

func toRecordDTO(record Record) RecordDTO {
	return RecordDTO{
		ID:          record.ID,
		Title:       record.Title,
		Category:    record.Category,
		Status:      record.Status,
		UpdatedAt:   record.UpdatedAt.Format(time.RFC3339),
		Version:     record.Version,
		DetailRoute: record.DetailRoute,
		Source:      FeatureKey,
	}
}

func newRequestID() string {
	buffer := make([]byte, 8)
	if _, err := rand.Read(buffer); err != nil {
		return "req-" + strconv.FormatInt(time.Now().UnixNano(), 10)
	}
	return "req-" + hex.EncodeToString(buffer)
}

func parseFilter(r *http.Request) Filter {
	query := r.URL.Query()
	page, _ := strconv.Atoi(query.Get("page"))
	pageSize, _ := strconv.Atoi(query.Get("pageSize"))
	return Filter{
		Query:    strings.TrimSpace(query.Get("q")),
		Category: strings.TrimSpace(query.Get("category")),
		Status:   strings.TrimSpace(query.Get("status")),
		Page:     page,
		PageSize: pageSize,
		Sort:     strings.TrimSpace(query.Get("sort")),
	}
}

// HandleProxy is the local request proxy for the named cross-route feature.
// It projects the ledger through one fixed DTO contract.
func HandleProxy(store *Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeAPIError(w, newAPIError(http.StatusMethodNotAllowed, "method_not_allowed", "GET required"))
			return
		}
		filter := parseFilter(r)
		view := strings.TrimSpace(r.URL.Query().Get("view"))
		if view == "" {
			view = ViewList
		}
		now := time.Now()
		response := ProxyResponse{
			Feature:         FeatureName,
			FeatureKey:      FeatureKey,
			ContractVersion: ContractVersion,
			RequestID:       newRequestID(),
			ServedAt:        now.Format(time.RFC3339),
			FixedFields:     append([]string(nil), fixedRecordFields...),
			Items:           []RecordDTO{},
		}

		if view == ViewDetail {
			id := strings.TrimSpace(r.URL.Query().Get("id"))
			record, ok := store.Get(id)
			if !ok {
				writeAPIError(w, newAPIError(http.StatusNotFound, ReasonRecordDeleted, "record not found: "+id))
				return
			}
			response.Items = append(response.Items, toRecordDTO(record))
			response.Metadata = ProxyMetadata{View: ViewDetail, Total: 1, Page: 1, PageSize: 1, Filter: filter, SourceRoute: record.DetailRoute, Upstream: "local-ledger"}
			writeJSON(w, http.StatusOK, response)
			return
		}

		records, total := store.List(filter)
		for _, record := range records {
			response.Items = append(response.Items, toRecordDTO(record))
		}
		page := filter.Page
		if page < 1 {
			page = 1
		}
		pageSize := normalizePageSize(filter.PageSize)
		response.Metadata = ProxyMetadata{
			View:        ViewList,
			Total:       total,
			Page:        page,
			PageSize:    pageSize,
			Filter:      filter,
			SourceRoute: "#/list",
			Upstream:    "local-ledger",
		}
		writeJSON(w, http.StatusOK, response)
	}
}

func HandleAvailability(store *Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeAPIError(w, newAPIError(http.StatusMethodNotAllowed, "method_not_allowed", "GET required"))
			return
		}
		ids := strings.Split(r.URL.Query().Get("ids"), ",")
		existing, missing := store.Availability(ids)
		writeJSON(w, http.StatusOK, AvailabilityResponse{Feature: FeatureName, Existing: existing, Missing: missing})
	}
}
