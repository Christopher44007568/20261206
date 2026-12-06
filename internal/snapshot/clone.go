package snapshot

import "encoding/json"

func cloneValue[T any](value T) T {
	var copied T
	raw, err := json.Marshal(value)
	if err != nil {
		return value
	}
	if err := json.Unmarshal(raw, &copied); err != nil {
		return value
	}
	return copied
}

func cloneSlice[T any](values []T) []T {
	if values == nil {
		return nil
	}
	return cloneValue(values)
}

func uniqueStrings(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	return result
}
