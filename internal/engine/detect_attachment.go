package engine

import (
	"fmt"
	"path/filepath"
	"strings"

	"xfcd/internal/model"
)

// evalAttachmentRef checks that an attachment field's reference resolves in
// the attachment registry and that the referenced file satisfies the field's
// accept list (extension, case-insensitive, or MIME wildcard).
func evalAttachmentRef(idx Index, r model.Rule, stamp string) []model.Conflict {
	f, ok := idx.Fields[r.AFieldID]
	if !ok || f.Value == "" {
		return nil
	}
	sec := idx.FieldSection[f.ID]
	srcA := fieldSource("A", f, sec)
	refID := f.Value
	key := model.KindAttachment + ":" + r.ID + ":" + refID

	att, found := idx.Attachments[refID]
	if !found {
		srcB := model.Source{
			Side:         "B",
			SourceKind:   "attachment",
			FieldLabel:   "附件登记库",
			Value:        fmt.Sprintf("引用 %s 在附件库中不存在", refID),
			RawValue:     refID,
			VersionLabel: "附件库无记录",
			Present:      false,
			RefID:        refID,
		}
		message := fmt.Sprintf("%s 引用的附件「%s」在附件库中找不到对应登记，引用方与附件库来源无法对上；附件引用冲突",
			f.Label, refID)
		c := conflictBase(r, model.KindAttachment, key, message,
			[]model.Source{srcA, srcB}, []string{f.ID}, []string{sec.ID}, sec.Hidden,
			"missing:"+refID, stamp)
		return []model.Conflict{c}
	}

	if attachmentAccepted(f.Accept, att) {
		return nil
	}
	ext := attachmentExt(att)
	kindLabel := ext
	if kindLabel == "" {
		kindLabel = att.Type
	}
	acceptText := strings.Join(f.Accept, "、")
	srcB := model.Source{
		Side:         "B",
		SourceKind:   "attachment",
		FieldLabel:   "附件登记库",
		Value:        fmt.Sprintf("%s（%s）", att.Name, kindLabel),
		RawValue:     att.ID,
		Version:      att.Version,
		VersionLabel: fmt.Sprintf("附件版本 v%d", att.Version),
		Present:      true,
		RefID:        att.ID,
		Attachment:   &att,
	}
	message := fmt.Sprintf("%s 引用的附件「%s」类型为 %s，不在允许范围 %s 内；附件引用冲突",
		f.Label, att.Name, kindLabel, acceptText)
	c := conflictBase(r, model.KindAttachment, key, message,
		[]model.Source{srcA, srcB}, []string{f.ID}, []string{sec.ID}, sec.Hidden,
		fmt.Sprintf("type:%s ext:%s accept:%s", att.Type, ext, acceptText), stamp)
	return []model.Conflict{c}
}

// attachmentExt returns the lower-cased extension including the dot, using
// the registry ext when present and falling back to the file name so that
// uppercase names such as SCAN.PNG still match ".png".
func attachmentExt(a model.Attachment) string {
	if a.Ext != "" {
		return strings.ToLower(a.Ext)
	}
	return strings.ToLower(filepath.Ext(a.Name))
}

// attachmentAccepted reports whether the attachment satisfies any accept
// pattern. Patterns starting with "." are extension matches; patterns
// containing "/" are MIME matches (supports "image/*" wildcards).
func attachmentAccepted(accept []string, a model.Attachment) bool {
	if len(accept) == 0 {
		return true
	}
	ext := attachmentExt(a)
	mime := strings.ToLower(strings.TrimSpace(a.Type))
	for _, pattern := range accept {
		p := strings.TrimSpace(pattern)
		if p == "" {
			continue
		}
		if strings.HasPrefix(p, ".") {
			if ext != "" && strings.EqualFold(ext, p) {
				return true
			}
			continue
		}
		if strings.Contains(p, "/") {
			if mime == "" {
				continue
			}
			if mime == strings.ToLower(p) {
				return true
			}
			if strings.HasSuffix(p, "/*") {
				family := strings.SplitN(p, "/", 2)[0]
				if strings.HasPrefix(mime, strings.ToLower(family)+"/") {
					return true
				}
			}
		}
	}
	return false
}
