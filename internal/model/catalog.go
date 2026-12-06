package model

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"cacheatlas/internal/version"
)

type Position struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type Dependency struct {
	Module     string `json:"module"`
	Constraint string `json:"constraint"`
}

type Version struct {
	Version      string       `json:"version"`
	BusinessNo   string       `json:"businessNo"`
	Published    string       `json:"published"`
	Summary      string       `json:"summary"`
	Dependencies []Dependency `json:"dependencies"`
}

type Module struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Subtitle string    `json:"subtitle"`
	Group    string    `json:"group"`
	Layer    int       `json:"layer"`
	Color    string    `json:"color"`
	Position Position  `json:"position"`
	Versions []Version `json:"versions"`
}

type Catalog struct {
	GeneratedAt string            `json:"generatedAt"`
	Baseline    map[string]string `json:"baseline"`
	Modules     []Module          `json:"modules"`
}

type SampleRef struct {
	Module  Module
	Version Version
}

func ParseCatalog(data []byte) (Catalog, error) {
	var catalog Catalog
	if err := json.Unmarshal(data, &catalog); err != nil {
		return Catalog{}, fmt.Errorf("decode catalog: %w", err)
	}
	if len(catalog.Modules) == 0 {
		return Catalog{}, fmt.Errorf("catalog has no modules")
	}
	byID := make(map[string]bool, len(catalog.Modules))
	for _, module := range catalog.Modules {
		if module.ID == "" {
			return Catalog{}, fmt.Errorf("module without id")
		}
		if byID[module.ID] {
			return Catalog{}, fmt.Errorf("duplicate module %q", module.ID)
		}
		byID[module.ID] = true
		if len(module.Versions) == 0 {
			return Catalog{}, fmt.Errorf("module %q has no versions", module.ID)
		}
		for _, sample := range module.Versions {
			if sample.BusinessNo == "" {
				return Catalog{}, fmt.Errorf("module %q version %q has no business number", module.ID, sample.Version)
			}
			if _, err := version.Compare(sample.Version, sample.Version); err != nil {
				return Catalog{}, fmt.Errorf("module %q: %w", module.ID, err)
			}
			for _, dep := range sample.Dependencies {
				if !byID[dep.Module] {
					// Forward references are checked after all modules are indexed.
				}
			}
		}
	}
	for _, module := range catalog.Modules {
		for _, sample := range module.Versions {
			for _, dep := range sample.Dependencies {
				if !byID[dep.Module] {
					return Catalog{}, fmt.Errorf("module %q version %q references unknown module %q", module.ID, sample.Version, dep.Module)
				}
			}
		}
	}
	for id := range catalog.Baseline {
		if !byID[id] {
			return Catalog{}, fmt.Errorf("baseline references unknown module %q", id)
		}
	}
	return catalog, nil
}

func (c Catalog) Module(id string) (Module, bool) {
	for _, module := range c.Modules {
		if module.ID == id {
			return module, true
		}
	}
	return Module{}, false
}

func (c Catalog) Version(moduleID, number string) (Version, bool) {
	module, ok := c.Module(moduleID)
	if !ok {
		return Version{}, false
	}
	for _, sample := range module.Versions {
		if sample.Version == number {
			return sample, true
		}
	}
	return Version{}, false
}

func (c Catalog) FindByBusinessNo(businessNo string) (SampleRef, bool) {
	needle := strings.TrimSpace(businessNo)
	for _, module := range c.Modules {
		for _, sample := range module.Versions {
			if strings.EqualFold(sample.BusinessNo, needle) {
				return SampleRef{Module: module, Version: sample}, true
			}
		}
	}
	return SampleRef{}, false
}

func (c Catalog) SortedVersions(moduleID string) []Version {
	module, ok := c.Module(moduleID)
	if !ok {
		return nil
	}
	out := append([]Version(nil), module.Versions...)
	sort.Slice(out, func(i, j int) bool {
		cmp, err := version.Compare(out[i].Version, out[j].Version)
		if err != nil {
			return out[i].Version < out[j].Version
		}
		return cmp < 0
	})
	return out
}

func (c Catalog) DependencyEdgeCount() int {
	seen := 0
	for _, module := range c.Modules {
		byVersion := map[string]bool{}
		for _, sample := range module.Versions {
			for _, dep := range sample.Dependencies {
				key := module.ID + "->" + dep.Module
				if !byVersion[key] {
					seen++
					byVersion[key] = true
				}
			}
		}
	}
	return seen
}
