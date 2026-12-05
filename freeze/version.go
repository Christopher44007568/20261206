package freeze

import (
	"errors"
	"strconv"
	"strings"
)

// ProtocolVersion is the request/response envelope version served by the proxy.
const ProtocolVersion = "1.2.0"

// MinSupportedVersion is the oldest client protocol the proxy still accepts.
const MinSupportedVersion = "1.0.0"

// ErrInvalidVersion is returned for malformed semantic versions.
var ErrInvalidVersion = errors.New("freeze: invalid semantic version")

// CompareVersions performs semantic-version comparison on major.minor.patch.
// It returns -1, 0, or 1 when a is respectively older than, equal to, or
// newer than b. Pre-release/build suffixes are ignored for ordering.
func CompareVersions(a, b string) (int, error) {
	partsA, err := parseVersion(a)
	if err != nil {
		return 0, err
	}
	partsB, err := parseVersion(b)
	if err != nil {
		return 0, err
	}
	for index := 0; index < 3; index++ {
		switch {
		case partsA[index] < partsB[index]:
			return -1, nil
		case partsA[index] > partsB[index]:
			return 1, nil
		}
	}
	return 0, nil
}

// IsSupported reports whether clientVersion is at least MinSupportedVersion.
func IsSupported(clientVersion string) bool {
	comparison, err := CompareVersions(clientVersion, MinSupportedVersion)
	if err != nil {
		return false
	}
	return comparison >= 0
}

func parseVersion(raw string) ([3]int, error) {
	var parts [3]int
	core := strings.FieldsFunc(raw, func(r rune) bool {
		return r == '-' || r == '+' || r == ' '
	})
	number := raw
	if len(core) > 0 {
		number = core[0]
	}
	segments := strings.Split(number, ".")
	if len(segments) != 3 {
		return parts, ErrInvalidVersion
	}
	for index, segment := range segments {
		value, err := strconv.Atoi(segment)
		if err != nil || value < 0 {
			return parts, ErrInvalidVersion
		}
		parts[index] = value
	}
	return parts, nil
}
