package server

import (
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
)

var lineNoise = regexp.MustCompile(`:\d+:\d+`)

// fingerprintOf 归一化堆栈（去掉行列号）后取哈希，作为聚类键。
func fingerprintOf(stack string) string {
	norm := lineNoise.ReplaceAllString(stack, "")
	sum := sha1.Sum([]byte(norm))
	return hex.EncodeToString(sum[:])[:12]
}

// RecomputeReport 描述一次分组重算的实际范围。
type RecomputeReport struct {
	ScopeSize   int       `json:"scopeSize"`
	NewErrors   int       `json:"newErrors"`
	GroupIDs    []string  `json:"groupIds"`
	PinnedSkip  int       `json:"pinnedSkip"`
	GeneratedAt time.Time `json:"generatedAt"`
}

// recompute 只重算“未固定队列 + 尚未消费的新错误”。
// 固定分组保持快照不动；命中固定指纹的新异常只进入未固定队列。
// 重复执行且数据无变化时，范围自然收缩为 0。
func (sc *Scenario) recompute() RecomputeReport {
	rep := RecomputeReport{GeneratedAt: time.Now()}

	for _, g := range sc.Groups {
		if g.Pinned {
			rep.PinnedSkip++
		}
	}

	// 统计尚未被消费的新错误。
	newByFP := map[string][]string{}
	for _, e := range sc.Errors {
		if sc.seen[e.ID] {
			continue
		}
		newByFP[e.Fingerprint] = append(newByFP[e.Fingerprint], e.ID)
		sc.seen[e.ID] = true
		rep.NewErrors++
	}

	// 无新错误且未发生清理等变更：范围收缩为 0，分组保持原样。
	if rep.NewErrors == 0 && !sc.dirty {
		return rep
	}
	sc.dirty = false

	unpinnedMembers := map[string][]string{}
	for id, g := range sc.Groups {
		if g.Pinned {
			continue
		}
		unpinnedMembers[g.Fingerprint] = append(unpinnedMembers[g.Fingerprint], g.ErrorIDs...)
		delete(sc.Groups, id)
	}

	scope := map[string][]string{}
	for fp, ids := range unpinnedMembers {
		scope[fp] = append(scope[fp], ids...)
	}
	for fp, ids := range newByFP {
		scope[fp] = append(scope[fp], ids...)
	}

	fps := make([]string, 0, len(scope))
	for fp := range scope {
		fps = append(fps, fp)
	}
	sort.Strings(fps)
	for _, fp := range fps {
		ids := dedupe(scope[fp])
		rep.ScopeSize += len(ids)
		g := sc.buildGroup(fp, ids)
		sc.Groups[g.ID] = g
		rep.GroupIDs = append(rep.GroupIDs, g.ID)
	}
	return rep
}

func (sc *Scenario) buildGroup(fp string, errIDs []string) *Group {
	sc.groupSeq++
	now := time.Now()
	var sample *ErrorRecord
	for _, id := range errIDs {
		if e := sc.Errors[id]; e != nil {
			sample = e
			break
		}
	}
	title, stack := fp, ""
	if sample != nil {
		title = fmt.Sprintf("%s @ %s", firstLine(sample.Message), sample.Component)
		stack = sample.Stack
	}
	return &Group{
		ID: fmt.Sprintf("grp-%04d", sc.groupSeq), Fingerprint: fp,
		Title: title, Stack: stack, ErrorIDs: errIDs,
		CreatedAt: now, UpdatedAt: now,
	}
}

// clearGroup 清理分组但不删除任何原始错误记录；
// 成员错误重新变为“未消费”，下次重算会回到未固定队列。
func (sc *Scenario) clearGroup(groupID string) bool {
	g, ok := sc.Groups[groupID]
	if !ok {
		return false
	}
	for _, id := range g.ErrorIDs {
		delete(sc.seen, id)
	}
	delete(sc.Groups, groupID)
	sc.dirty = true
	return true
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}

func dedupe(in []string) []string {
	seen := map[string]bool{}
	out := in[:0]
	for _, v := range in {
		if !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}
