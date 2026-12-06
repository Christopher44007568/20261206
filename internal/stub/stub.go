package stub

import (
	"fmt"

	"cacheatlas/internal/model"
	"cacheatlas/internal/version"
)

// SampleLocator is the local test seam used by cache switching tests.
type SampleLocator interface {
	LocateByBusinessNo(businessNo string) (model.SampleRef, error)
	CompareByBusinessNo(left, right string) (Comparison, error)
}

type Comparison struct {
	Left     model.SampleRef `json:"left"`
	Right    model.SampleRef `json:"right"`
	Value    int             `json:"value"`
	Relation string          `json:"relation"`
}

type LocalStub struct {
	catalog model.Catalog
}

func New(catalog model.Catalog) *LocalStub {
	return &LocalStub{catalog: catalog}
}

func (s *LocalStub) LocateByBusinessNo(businessNo string) (model.SampleRef, error) {
	ref, ok := s.catalog.FindByBusinessNo(businessNo)
	if !ok {
		return model.SampleRef{}, fmt.Errorf("sample %q not found", businessNo)
	}
	return ref, nil
}

func (s *LocalStub) CompareByBusinessNo(left, right string) (Comparison, error) {
	leftRef, err := s.LocateByBusinessNo(left)
	if err != nil {
		return Comparison{}, err
	}
	rightRef, err := s.LocateByBusinessNo(right)
	if err != nil {
		return Comparison{}, err
	}
	value, err := version.Compare(leftRef.Version.Version, rightRef.Version.Version)
	if err != nil {
		return Comparison{}, err
	}
	return Comparison{
		Left:     leftRef,
		Right:    rightRef,
		Value:    value,
		Relation: relation(value),
	}, nil
}

func CompareVersions(left, right string) (Comparison, error) {
	value, err := version.Compare(left, right)
	if err != nil {
		return Comparison{}, err
	}
	return Comparison{Value: value, Relation: relation(value)}, nil
}

func relation(value int) string {
	switch {
	case value < 0:
		return "older"
	case value > 0:
		return "newer"
	default:
		return "equal"
	}
}
