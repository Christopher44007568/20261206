package main

import "time"

// Replacement 是一条可预览、可应用、可单独回退的物理属性迁移。
type Replacement struct {
	ID              string     `json:"id"`
	File            string     `json:"file"`
	RelativeFile    string     `json:"relativeFile"`
	StyleBlock      int        `json:"styleBlock"`
	Selector        string     `json:"selector"`
	Property        string     `json:"property"`
	LogicalProperty string     `json:"logicalProperty"`
	Value           string     `json:"value"`
	OriginalDecl    string     `json:"originalDeclaration"`
	MigratedDecl    string     `json:"migratedDeclaration"`
	EditKind        string     `json:"editKind"` // property | value
	Family          string     `json:"family"`   // margin | padding | border | position | alignment | float
	Axis            string     `json:"axis"`     // inline-start | inline-end
	Line            int        `json:"line"`
	Column          int        `json:"column"`
	PropertyStart   int        `json:"-"`
	PropertyEnd     int        `json:"-"`
	ValueStart      int        `json:"-"`
	ValueEnd        int        `json:"-"`
	NewText         string     `json:"-"`
	MappingRule     string     `json:"mappingRule"`
	LayoutNote      string     `json:"layoutNote"`
	AppliedChangeID string     `json:"appliedChangeId,omitempty"`
	AppliedAt       *time.Time `json:"appliedAt,omitempty"`
	Reverted        bool       `json:"reverted,omitempty"`
}

type ScannedFile struct {
	Path            string        `json:"path"`
	Relative        string        `json:"relative"`
	Language        string        `json:"language"`
	Size            int           `json:"size"`
	SHA256          string        `json:"sha256"`
	Content         string        `json:"content"`
	MigratedContent string        `json:"migratedContent"`
	Replacements    []Replacement `json:"replacements"`
}

type ScanSummary struct {
	Files          int `json:"files"`
	Replacements   int `json:"replacements"`
	PropertyEdits  int `json:"propertyEdits"`
	ValueEdits     int `json:"valueEdits"`
	StartMappings  int `json:"startMappings"`
	EndMappings    int `json:"endMappings"`
	BorderMappings int `json:"borderMappings"`
}

type ScanReport struct {
	Root         string        `json:"root"`
	ScannedAt    time.Time     `json:"scannedAt"`
	Files        []ScannedFile `json:"files"`
	Replacements []Replacement `json:"replacements"`
	Summary      ScanSummary   `json:"summary"`
	Warnings     []string      `json:"warnings"`
}

type Edit struct {
	Start int    `json:"start"`
	End   int    `json:"end"`
	Text  string `json:"text"`
}

type Fault struct {
	Code    string            `json:"code"`
	Message string            `json:"message"`
	Stage   string            `json:"stage,omitempty"`
	Path    string            `json:"path,omitempty"`
	Details map[string]string `json:"details,omitempty"`
}

func (f *Fault) Error() string {
	if f == nil {
		return ""
	}
	if f.Message != "" {
		return f.Message
	}
	return f.Code
}
