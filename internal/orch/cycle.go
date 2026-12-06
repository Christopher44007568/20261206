package orch

import (
	"sort"
	"strings"
)

// FindCycles 在依赖图中查找闭合路径（按字典序旋转去重，最多 limit 条）。
func FindCycles(g *Graph, limit int) []CyclePath {
	adj := map[string][]Edge{}
	for _, e := range g.Edges {
		adj[e.From] = append(adj[e.From], e)
	}
	for k := range adj {
		sort.Slice(adj[k], func(i, j int) bool { return adj[k][i].To < adj[k][j].To })
	}
	colors := map[string]int{} // 0 白 / 1 灰（DFS 栈上）/ 2 黑
	var stack []string
	var stackEdges []Edge
	var cycles []CyclePath
	seenPath := map[string]bool{}

	var dfs func(node string)
	dfs = func(node string) {
		colors[node] = 1
		stack = append(stack, node)
		for _, e := range adj[node] {
			switch colors[e.To] {
			case 0:
				stackEdges = append(stackEdges, e)
				dfs(e.To)
				stackEdges = stackEdges[:len(stackEdges)-1]
			case 1:
				start := 0
				for i, n := range stack {
					if n == e.To {
						start = i
						break
					}
				}
				cycNodes := append([]string{}, stack[start:]...)
				cycEdges := append([]Edge{}, stackEdges[start:]...)
				cycEdges = append(cycEdges, e)
				key := cycleKey(cycNodes)
				if !seenPath[key] {
					seenPath[key] = true
					path := CyclePath{Nodes: append(append([]string{}, cycNodes...), e.To)}
					for _, ce := range cycEdges {
						path.EdgeRules = append(path.EdgeRules, ce.RuleID)
					}
					path.Detail = formatCycle(path)
					cycles = append(cycles, path)
					if limit > 0 && len(cycles) >= limit {
						return
					}
				}
			}
			if limit > 0 && len(cycles) >= limit {
				return
			}
		}
		stack = stack[:len(stack)-1]
		colors[node] = 2
	}
	for _, n := range g.Nodes {
		if colors[n] == 0 {
			dfs(n)
		}
		if limit > 0 && len(cycles) >= limit {
			break
		}
	}
	return cycles
}

func cycleKey(nodes []string) string {
	if len(nodes) == 0 {
		return ""
	}
	best := 0
	for i := 1; i < len(nodes); i++ {
		if nodes[i] < nodes[best] {
			best = i
		}
	}
	rotated := append(append([]string{}, nodes[best:]...), nodes[:best]...)
	return strings.Join(rotated, "→")
}

func formatCycle(p CyclePath) string {
	return strings.Join(p.Nodes, " → ") + " （闭合路径；边规则: " + strings.Join(p.EdgeRules, " / ") + "）"
}
