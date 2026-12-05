package wizard

// Step identifiers in display order.
const (
	StepBasics  = "basics"
	StepTargets = "targets"
	StepEnv     = "env"
	StepAssign  = "assign"
	StepReview  = "review"
)

// StepOrder is the canonical ordering of the wizard steps.
var StepOrder = []string{StepBasics, StepTargets, StepEnv, StepAssign, StepReview}

// StepIndex maps a step id to its position in StepOrder.
var StepIndex = func() map[string]int {
	m := make(map[string]int, len(StepOrder))
	for i, s := range StepOrder {
		m[s] = i
	}
	return m
}()

// Dependency declares that step Downstream consumes field Field of step Upstream.
type Dependency struct {
	Upstream   string
	Field      string
	Downstream string
}

// dependencies is the field-level dependency graph used for selective
// invalidation. Only steps that actually consume a changed field are cleared.
var dependencies = []Dependency{
	{StepBasics, "category", StepTargets},
	{StepBasics, "region", StepEnv},
	{StepTargets, "hosts", StepAssign},
	{StepEnv, "envType", StepAssign},
	{StepAssign, "assignments", StepReview},
}

// dependents maps "step/field" to the directly dependent downstream steps.
var dependents = func() map[string][]string {
	m := map[string][]string{}
	for _, d := range dependencies {
		key := d.Upstream + "/" + d.Field
		m[key] = append(m[key], d.Downstream)
	}
	return m
}()

// consumedFields lists the upstream (step, field) pairs that step s consumes.
var consumedFields = func() map[string][]Dependency {
	m := map[string][]Dependency{}
	for _, d := range dependencies {
		m[d.Downstream] = append(m[d.Downstream], d)
	}
	return m
}()

// outEdges maps an upstream step to every step directly downstream of it,
// independent of field. Used for the transitive invalidation sweep.
var outEdges = func() map[string][]string {
	m := map[string]map[string]bool{}
	for _, d := range dependencies {
		if m[d.Upstream] == nil {
			m[d.Upstream] = map[string]bool{}
		}
		m[d.Upstream][d.Downstream] = true
	}
	out := map[string][]string{}
	for step, set := range m {
		for down := range set {
			out[step] = append(out[step], down)
		}
	}
	return out
}()

// InvalidatedSteps performs a transitive sweep over the dependency graph and
// returns every downstream step that (transitively) consumes one of the
// changed fields. The returned set never contains the edited step itself and
// is ordered by wizard position.
func InvalidatedSteps(changed map[string][]string) []string {
	hit := map[string]bool{}
	frontier := []Dependency{}
	for step, fields := range changed {
		for _, field := range fields {
			for _, down := range dependents[step+"/"+field] {
				frontier = append(frontier, Dependency{Upstream: step, Field: field, Downstream: down})
			}
		}
	}

	for len(frontier) > 0 {
		next := frontier[0].Downstream
		frontier = frontier[1:]
		if hit[next] {
			continue
		}
		hit[next] = true
		// An invalidated step dirties everything directly downstream, and the
		// BFS repeats until the full transitive closure is collected.
		for _, down := range outEdges[next] {
			if !hit[down] {
				frontier = append(frontier, Dependency{Upstream: next, Downstream: down})
			}
		}
	}

	out := make([]string, 0, len(hit))
	for _, s := range StepOrder {
		if hit[s] {
			out = append(out, s)
		}
	}
	return out
}

// InvalidationReasons renders human-readable reasons for an invalidated step.
func InvalidationReasons(step string, changed map[string][]string) []string {
	reasons := []string{}
	for _, dep := range consumedFields[step] {
		for _, field := range changed[dep.Upstream] {
			if field == dep.Field {
				reasons = append(reasons, dep.Upstream+"."+dep.Field+" changed")
			}
		}
	}
	return reasons
}
