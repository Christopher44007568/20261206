package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"time"
)

type ProxyMeta struct {
	Name        string `json:"name"`
	Upstream    string `json:"upstream"`
	RequestID   string `json:"requestId"`
	ForwardedAt string `json:"forwardedAt"`
}

type TraceContext struct {
	Source    string `json:"source"`
	Version   string `json:"version"`
	Filter    string `json:"filter,omitempty"`
	RequestID string `json:"requestId"`
}

type PayloadResponse struct {
	OK                 bool               `json:"ok"`
	Service            string             `json:"service"`
	Proxy              ProxyMeta          `json:"proxy"`
	SchemaVersion      string             `json:"schemaVersion"`
	Version            string             `json:"version"`
	PayloadID          string             `json:"payloadId"`
	GeneratedAt        string             `json:"generatedAt"`
	Source             string             `json:"source"`
	SceneID            string             `json:"sceneId"`
	Title              string             `json:"title"`
	Description        string             `json:"description"`
	FieldID            string             `json:"fieldId"`
	InitialText        string             `json:"initialText"`
	BaseSelection      Selection          `json:"baseSelection"`
	PunctuationEnabled bool               `json:"punctuationEnabled"`
	CurrentFrame       int                `json:"currentFrame"`
	FrameCount         int                `json:"frameCount"`
	Frames             []Frame            `json:"frames"`
	Frame              *Frame             `json:"frame,omitempty"`
	FinalConfirmation  *FinalConfirmation `json:"finalConfirmation,omitempty"`
	Failure            *Fault             `json:"failure,omitempty"`
	TraceContext       TraceContext       `json:"traceContext"`
}

type PayloadOptions struct {
	SceneID    string
	Source     string
	Version    string
	Filter     string
	FrameIndex *int
	RequestID  string
}

func newRequestID() string {
	raw := make([]byte, 6)
	if _, err := rand.Read(raw); err != nil {
		return fmt.Sprintf("req-%d", time.Now().UnixNano())
	}
	return "req-" + hex.EncodeToString(raw)
}

func renderFrameForScene(scene *Scene, frame Frame, index int) *RenderState {
	baseText := scene.InitialText
	base := scene.BaseSelection

	if frame.Fault != nil {
		return nil
	}

	switch frame.Action {
	case "composition-commit":
		value := sliceUTF16(baseText, 0, base.Start) + frame.Text + sliceUTF16(baseText, base.End, utf16Len(baseText))
		start := base.Start + utf16Len(frame.Text)
		end := start
		if frame.Selection != nil {
			start = frame.Selection.Start
			end = frame.Selection.End
		}
		return &RenderState{Value: value, SelectionStart: start, SelectionEnd: end, Mode: "committed", Phase: "commit"}
	case "composition-cancel":
		selection := base
		if frame.Selection != nil {
			selection = *frame.Selection
		}
		return &RenderState{Value: baseText, SelectionStart: selection.Start, SelectionEnd: selection.End, Mode: "idle", Phase: "cancel"}
	case "workspace-paste", "workspace-undo":
		return nil
	default:
		display := frame.DisplayText
		if display == "" {
			display = frame.Draft
		}
		caret := utf16Len(display)
		if frame.Caret != nil {
			caret = *frame.Caret
		}
		value := sliceUTF16(baseText, 0, base.Start) + display + sliceUTF16(baseText, base.End, utf16Len(baseText))
		selectionStart := base.Start + caret
		return &RenderState{
			Value:            value,
			SelectionStart:   selectionStart,
			SelectionEnd:     selectionStart,
			CompositionStart: base.Start,
			CompositionEnd:   base.Start + utf16Len(display),
			Mode:             "composition",
			Phase:            frame.Action,
		}
	}
}

func BuildPayload(catalog *Catalog, options PayloadOptions) (*PayloadResponse, error) {
	sceneID := options.SceneID
	if sceneID == "" {
		sceneID = catalog.Scenes[0].ID
	}
	scene, ok := catalog.Scene(sceneID)
	if !ok {
		return nil, &HTTPError{Status: http.StatusNotFound, Code: "SCENE_NOT_FOUND", Message: "未知 IME 场景：" + sceneID}
	}
	source := options.Source
	if source == "" {
		source = scene.Source
	}
	if source == "" {
		source = serviceName
	}
	version := options.Version
	if version == "" {
		version = catalog.PayloadVersion
	}
	requestID := options.RequestID
	if requestID == "" {
		requestID = newRequestID()
	}

	frames := make([]Frame, len(scene.Frames))
	var firstFault *Fault
	for i, frame := range scene.Frames {
		copied := frame
		copied.Render = renderFrameForScene(scene, frame, i)
		frames[i] = copied
		if copied.Fault != nil && firstFault == nil {
			fault := copied.Fault
			if fault.Path == "" {
				fault.Path = fmt.Sprintf("scenes[%s].frames[%d]", scene.ID, i)
			}
			if fault.Position == "" {
				fault.Position = fmt.Sprintf("%s@%d", fault.Step, i)
			}
			firstFault = fault
		}
	}

	currentFrame := -1
	var selectedFrame *Frame
	if options.FrameIndex != nil {
		index := *options.FrameIndex
		if index < 0 || index >= len(frames) {
			return nil, &HTTPError{Status: http.StatusBadRequest, Code: "FRAME_INDEX_OUT_OF_RANGE", Message: "frame 索引超出场景范围"}
		}
		currentFrame = index
		frame := frames[index]
		selectedFrame = &frame
		frames = []Frame{frame}
	}

	payloadID := fmt.Sprintf("pl-%s-%s", scene.ID, catalog.PayloadVersion)
	response := &PayloadResponse{
		OK:                 true,
		Service:            serviceName,
		Proxy:              ProxyMeta{Name: "Go IME composition request proxy", Upstream: "embedded deterministic IME mock", RequestID: requestID, ForwardedAt: time.Now().UTC().Format(time.RFC3339Nano)},
		SchemaVersion:      catalog.SchemaVersion,
		Version:            version,
		PayloadID:          payloadID,
		GeneratedAt:        time.Now().UTC().Format(time.RFC3339Nano),
		Source:             source,
		SceneID:            scene.ID,
		Title:              scene.Title,
		Description:        scene.Description,
		FieldID:            scene.FieldID,
		InitialText:        scene.InitialText,
		BaseSelection:      scene.BaseSelection,
		PunctuationEnabled: boolValue(scene.PunctuationEnabled, true),
		CurrentFrame:       currentFrame,
		FrameCount:         len(scene.Frames),
		Frames:             frames,
		Frame:              selectedFrame,
		FinalConfirmation:  scene.FinalConfirmation,
		Failure:            firstFault,
		TraceContext:       TraceContext{Source: source, Version: version, Filter: options.Filter, RequestID: requestID},
	}
	return response, nil
}

type HTTPError struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *HTTPError) Error() string { return e.Code + ": " + e.Message }
