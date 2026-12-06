package planner

import (
	"fmt"
	"hash/fnv"
	"sort"
	"strings"

	"cacheatlas/internal/model"
	"cacheatlas/internal/version"
)

type Requirement struct {
	From       string `json:"from"`
	FromName   string `json:"fromName"`
	Constraint string `json:"constraint"`
}

type Violation struct {
	Module     string `json:"module"`
	ModuleName string `json:"moduleName"`
	Type       string `json:"type"`
	Dependency string `json:"dependency,omitempty"`
	Constraint string `json:"constraint,omitempty"`
	Reason     string `json:"reason"`
}

type Update struct {
	Module      string `json:"module"`
	ModuleName  string `json:"moduleName"`
	FromVersion string `json:"fromVersion"`
	ToVersion   string `json:"toVersion"`
	BusinessNo  string `json:"businessNo"`
	Source      string `json:"source"`
	Direct      bool   `json:"direct"`
	Reason      string `json:"reason"`
}

type ClosureItem struct {
	Module          string        `json:"module"`
	ModuleName      string        `json:"moduleName"`
	CurrentVersion  string        `json:"currentVersion"`
	SelectedVersion string        `json:"selectedVersion"`
	BusinessNo      string        `json:"businessNo"`
	State           string        `json:"state"`
	RequiredBy      []Requirement `json:"requiredBy"`
}

type Plan struct {
	TransactionID    string        `json:"transactionId"`
	TargetModule     string        `json:"targetModule"`
	TargetName       string        `json:"targetName"`
	TargetVersion    string        `json:"targetVersion"`
	CurrentVersion   string        `json:"currentVersion"`
	Comparison       int           `json:"comparison"`
	Status           string        `json:"status"`
	Executable       bool          `json:"executable"`
	Updates          []Update      `json:"updates"`
	Closure          []ClosureItem `json:"closure"`
	Violations       []Violation   `json:"violations"`
	AffectedModules  []string      `json:"affectedModules"`
	KeptModules      []string      `json:"keptModules"`
	StepCount        int           `json:"stepCount"`
	CheckedEdgeCount int           `json:"checkedEdgeCount"`
}

type resolver struct {
	catalog      model.Catalog
	installed    map[string]string
	selected     map[string]string
	targetModule string
	targetVer    string
	requirements map[string][]Requirement
	closure      map[string]*ClosureItem
	expanded     map[string]string
	queue        []string
	updates      map[string]Update
	violations   []Violation
}

// ComputePlan resolves a dependency closure and returns a side-effect-free plan.
func ComputePlan(catalog model.Catalog, installed map[string]string, targetModule, targetVersion string) (Plan, error) {
	target, ok := catalog.Module(targetModule)
	if !ok {
		return Plan{}, fmt.Errorf("unknown target module %q", targetModule)
	}
	targetSample, ok := catalog.Version(targetModule, targetVersion)
	if !ok {
		return Plan{}, fmt.Errorf("module %q has no sample version %q", targetModule, targetVersion)
	}
	if violations := ValidateInstalled(catalog, installed); len(violations) > 0 {
		return Plan{
			TransactionID:  transactionID(targetModule, installed[targetModule], targetVersion, installed),
			TargetModule:   targetModule,
			TargetName:     target.Name,
			TargetVersion:  targetVersion,
			CurrentVersion: installed[targetModule],
			Comparison:     compareOrZero(installed[targetModule], targetVersion),
			Status:         "blocked",
			Executable:     false,
			Updates:        []Update{},
			Closure: []ClosureItem{{
				Module:          targetModule,
				ModuleName:      target.Name,
				CurrentVersion:  installed[targetModule],
				SelectedVersion: targetVersion,
				BusinessNo:      targetSample.BusinessNo,
				State:           "target",
			}},
			Violations:       violations,
			AffectedModules:  []string{},
			KeptModules:      []string{},
			CheckedEdgeCount: len(violations),
		}, nil
	}
	r := &resolver{
		catalog:      catalog,
		installed:    copyVersions(installed),
		selected:     copyVersions(installed),
		targetModule: targetModule,
		targetVer:    targetVersion,
		requirements: map[string][]Requirement{},
		closure:      map[string]*ClosureItem{},
		expanded:     map[string]string{},
		updates:      map[string]Update{},
	}
	r.selected[targetModule] = targetVersion
	r.queue = append(r.queue, targetModule)
	r.resolveClosure()
	r.validateSelected()
	r.collectUpdates(target)
	plan := r.buildPlan(target, installed)
	return plan, nil
}

func (r *resolver) resolveClosure() {
	for len(r.queue) > 0 {
		current := r.queue[0]
		r.queue = r.queue[1:]
		selected := r.selected[current]
		if selected == "" {
			r.addViolation(current, "", "", "missing", "依赖模块未安装")
			continue
		}
		if r.expanded[current] == selected {
			continue
		}
		r.expanded[current] = selected
		module, ok := r.catalog.Module(current)
		if !ok {
			r.addViolation(current, "", "", "unknown-module", "目录中不存在该模块")
			continue
		}
		sample, ok := r.catalog.Version(current, selected)
		if !ok {
			r.addViolation(current, "", "", "unknown-version", "已安装版本不在本地样例目录中")
			continue
		}
		item := r.closureItem(current, module, sample)
		for _, dep := range sample.Dependencies {
			req := Requirement{From: current, FromName: module.Name, Constraint: dep.Constraint}
			r.requirements[dep.Module] = append(r.requirements[dep.Module], req)
			depModule, ok := r.catalog.Module(dep.Module)
			if !ok {
				r.addViolation(dep.Module, "", "", "unknown-module", "依赖模块不在目录中")
				continue
			}
			if dep.Module != current {
				r.ensureDependency(depModule, r.requirements[dep.Module])
			}
			if other, exists := r.closure[dep.Module]; exists {
				other.RequiredBy = append(other.RequiredBy, req)
			} else {
				r.closure[dep.Module] = &ClosureItem{
					Module:          dep.Module,
					ModuleName:      depModule.Name,
					CurrentVersion:  r.selected[dep.Module],
					SelectedVersion: r.selected[dep.Module],
					RequiredBy:      []Requirement{req},
				}
			}
			r.queue = append(r.queue, dep.Module)
		}
		*item = r.closureValues(current, module, selected, r.requirements[current])
	}
}

func (r *resolver) ensureDependency(module model.Module, requirements []Requirement) {
	current := r.selected[module.ID]
	if current != "" && r.satisfiesAll(current, requirements) {
		return
	}
	if module.ID == r.targetModule {
		r.addViolation(module.ID, module.Name, "", "target-constraint", "目标版本不满足已发现的依赖约束")
		return
	}
	best, ok := r.bestVersion(module.ID, requirements)
	if !ok {
		r.addViolation(module.ID, module.Name, "", "no-satisfying-version", "没有可用版本同时满足全部依赖约束")
		return
	}
	if current == best {
		return
	}
	r.selected[module.ID] = best
}

func (r *resolver) bestVersion(moduleID string, requirements []Requirement) (string, bool) {
	versions := r.catalog.SortedVersions(moduleID)
	for i := len(versions) - 1; i >= 0; i-- {
		if r.satisfiesAll(versions[i].Version, requirements) {
			return versions[i].Version, true
		}
	}
	return "", false
}

func (r *resolver) satisfiesAll(candidate string, requirements []Requirement) bool {
	for _, req := range requirements {
		if !version.Satisfies(candidate, req.Constraint) {
			return false
		}
	}
	return true
}

func (r *resolver) validateSelected() {
	for moduleID, selected := range r.selected {
		module, ok := r.catalog.Module(moduleID)
		if !ok {
			r.addViolation(moduleID, "", "", "unknown-module", "缓存中存在未知模块")
			continue
		}
		sample, ok := r.catalog.Version(moduleID, selected)
		if !ok {
			r.addViolation(moduleID, module.Name, "", "unknown-version", "已安装版本不在样例目录中")
			continue
		}
		for _, dep := range sample.Dependencies {
			r.addEdgeCheck()
			depVersion := r.selected[dep.Module]
			if depVersion == "" {
				r.addViolation(moduleID, module.Name, dep.Module, "missing-dependency", "依赖模块缺失")
				continue
			}
			if !version.Satisfies(depVersion, dep.Constraint) {
				kind := "incompatible-dependency"
				if _, changed := r.updates[dep.Module]; changed || r.isChanged(dep.Module) {
					kind = "dependent-conflict"
				}
				r.addViolation(moduleID, module.Name, dep.Module, kind,
					fmt.Sprintf("需要 %s %s，当前解析为 %s", dep.Module, dep.Constraint, depVersion))
			}
		}
	}
}

func (r *resolver) collectUpdates(target model.Module) {
	for moduleID, selected := range r.selected {
		before := r.installed[moduleID]
		if before == selected {
			continue
		}
		module, ok := r.catalog.Module(moduleID)
		if !ok {
			continue
		}
		sample, ok := r.catalog.Version(moduleID, selected)
		if !ok {
			continue
		}
		reason := "依赖闭包解析结果"
		if moduleID == target.ID {
			reason = "用户选择的目标版本"
		} else if reqs := r.requirements[moduleID]; len(reqs) > 0 {
			reason = constraintReason(reqs)
		}
		r.updates[moduleID] = Update{
			Module:      moduleID,
			ModuleName:  module.Name,
			FromVersion: before,
			ToVersion:   selected,
			BusinessNo:  sample.BusinessNo,
			Source:      "local-sample/" + sample.BusinessNo,
			Direct:      r.isDirect(target.ID, moduleID),
			Reason:      reason,
		}
	}
}

func (r *resolver) isDirect(targetID, dependencyID string) bool {
	sample, ok := r.catalog.Version(targetID, r.selected[targetID])
	if !ok {
		return false
	}
	for _, dep := range sample.Dependencies {
		if dep.Module == dependencyID {
			return true
		}
	}
	return false
}

func (r *resolver) isChanged(moduleID string) bool {
	return r.installed[moduleID] != "" && r.installed[moduleID] != r.selected[moduleID]
}

func (r *resolver) buildPlan(target model.Module, installed map[string]string) Plan {
	updates := r.orderedUpdates()
	closure := r.orderedClosure(target.ID)
	kept := make([]string, 0, len(r.selected)-len(updates))
	for moduleID, selected := range r.selected {
		if installed[moduleID] == selected {
			kept = append(kept, moduleID)
		}
	}
	sort.Strings(kept)
	plan := Plan{
		TargetModule:     target.ID,
		TargetName:       target.Name,
		TargetVersion:    r.targetVer,
		CurrentVersion:   installed[target.ID],
		Status:           "ready",
		Executable:       len(r.violations) == 0,
		Updates:          updates,
		Closure:          closure,
		Violations:       dedupeViolations(r.violations),
		AffectedModules:  make([]string, 0, len(updates)),
		KeptModules:      kept,
		StepCount:        len(updates),
		CheckedEdgeCount: r.checkedEdges(),
	}
	plan.Comparison = compareOrZero(plan.CurrentVersion, plan.TargetVersion)
	if !plan.Executable {
		plan.Status = "blocked"
	}
	if current := installed[target.ID]; current != "" {
		plan.TransactionID = transactionID(target.ID, current, r.targetVer, installed)
	} else {
		plan.TransactionID = transactionID(target.ID, "-", r.targetVer, installed)
	}
	for _, update := range updates {
		plan.AffectedModules = append(plan.AffectedModules, update.Module)
	}
	return plan
}

func (r *resolver) closureItem(moduleID string, module model.Module, sample model.Version) *ClosureItem {
	item, ok := r.closure[moduleID]
	if !ok {
		item = &ClosureItem{Module: moduleID}
		r.closure[moduleID] = item
	}
	*item = r.closureValues(moduleID, module, r.selected[moduleID], r.requirements[moduleID])
	return item
}

func (r *resolver) closureValues(moduleID string, module model.Module, selected string, reqs []Requirement) ClosureItem {
	sample, _ := r.catalog.Version(moduleID, selected)
	state := "keep"
	if r.installed[moduleID] != selected {
		state = "replace"
	}
	if moduleID == r.targetModule {
		state = "target"
	}
	return ClosureItem{
		Module:          moduleID,
		ModuleName:      module.Name,
		CurrentVersion:  r.installed[moduleID],
		SelectedVersion: selected,
		BusinessNo:      sample.BusinessNo,
		State:           state,
		RequiredBy:      append([]Requirement(nil), reqs...),
	}
}

func (r *resolver) orderedUpdates() []Update {
	updates := make([]Update, 0, len(r.updates))
	visited := map[string]bool{}
	var visit func(string)
	visit = func(moduleID string) {
		if visited[moduleID] {
			return
		}
		update, ok := r.updates[moduleID]
		if !ok {
			return
		}
		visited[moduleID] = true
		sample, _ := r.catalog.Version(moduleID, update.ToVersion)
		for _, dep := range sample.Dependencies {
			if _, changed := r.updates[dep.Module]; changed {
				visit(dep.Module)
			}
		}
		updates = append(updates, update)
	}
	ids := make([]string, 0, len(r.updates))
	for id := range r.updates {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		visit(id)
	}
	return updates
}

func (r *resolver) orderedClosure(targetID string) []ClosureItem {
	items := make([]ClosureItem, 0, len(r.closure))
	seen := map[string]bool{}
	var walk func(string)
	walk = func(moduleID string) {
		if seen[moduleID] {
			return
		}
		item, ok := r.closure[moduleID]
		if !ok {
			return
		}
		seen[moduleID] = true
		items = append(items, *item)
		sample, _ := r.catalog.Version(moduleID, item.SelectedVersion)
		for _, dep := range sample.Dependencies {
			walk(dep.Module)
		}
	}
	walk(targetID)
	return items
}

func (r *resolver) checkedEdges() int {
	total := 0
	for moduleID := range r.selected {
		sample, ok := r.catalog.Version(moduleID, r.selected[moduleID])
		if ok {
			total += len(sample.Dependencies)
		}
	}
	return total
}

func (r *resolver) addEdgeCheck() {}

func (r *resolver) addViolation(module, name, dependency, kind, reason string) {
	for _, existing := range r.violations {
		if existing.Module == module && existing.Dependency == dependency && existing.Reason == reason {
			return
		}
	}
	r.violations = append(r.violations, Violation{
		Module:     module,
		ModuleName: name,
		Type:       kind,
		Dependency: dependency,
		Reason:     reason,
	})
}

func dedupeViolations(in []Violation) []Violation {
	seen := map[string]bool{}
	out := make([]Violation, 0, len(in))
	for _, item := range in {
		key := item.Type + "|" + item.Module + "|" + item.Dependency + "|" + item.Reason
		if !seen[key] {
			seen[key] = true
			out = append(out, item)
		}
	}
	return out
}

func constraintReason(requirements []Requirement) string {
	parts := make([]string, 0, len(requirements))
	for _, req := range requirements {
		parts = append(parts, req.FromName+" "+req.Constraint)
	}
	return "满足 " + strings.Join(parts, "、")
}

func compareOrZero(left, right string) int {
	cmp, err := version.Compare(left, right)
	if err != nil {
		return 0
	}
	return cmp
}

func copyVersions(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}

// ValidateInstalled checks the complete dependency graph of an active cache.
func ValidateInstalled(catalog model.Catalog, installed map[string]string) []Violation {
	r := &resolver{catalog: catalog, selected: copyVersions(installed), violations: []Violation{}}
	r.validateSelected()
	return dedupeViolations(r.violations)
}

func transactionID(target, from, to string, installed map[string]string) string {
	h := fnv.New32a()
	for id, v := range installed {
		_, _ = h.Write([]byte(id + "=" + v + ";"))
	}
	_, _ = h.Write([]byte(target + ":" + from + ">" + to))
	return fmt.Sprintf("txn-%s-%s-%08x", strings.ReplaceAll(target, "-", ""), strings.ReplaceAll(to, ".", ""), h.Sum32())
}
