package main

import "strconv"
import "strings"

// compareSemver 比较 x 与 y 的数字版本号；返回 -1/0/1，非法输入按 0 处理。
func compareSemver(x, y string) int {
	px := parseSemver(x)
	py := parseSemver(y)
	for i := 0; i < 3; i++ {
		if px[i] < py[i] {
			return -1
		}
		if px[i] > py[i] {
			return 1
		}
	}
	return 0
}

func parseSemver(v string) [3]int {
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	parts := strings.SplitN(v, "-", 2)
	nums := strings.Split(parts[0], ".")
	var out [3]int
	for i := 0; i < len(nums) && i < 3; i++ {
		n, _ := strconv.Atoi(strings.TrimSpace(nums[i]))
		out[i] = n
	}
	return out
}

// schemaSupported：接受主版本 >= 1 的数据结构（1.x 向前兼容），拒绝 0.x 旧结构。
func schemaSupported(v string) bool {
	p := parseSemver(v)
	return p[0] >= 1
}

// ImportLegacy 导入旧版批量环节数据：
// 1) 核对 schema 版本；2) 一律生成新任务号（不复用旧 task_no）；
// 3) 逐条核对记录版本；4) 直接跑一遍全量校验/预演，失败项留在同一事务内修正。
func (svc *Service) ImportLegacy(exp *LegacyExport, source string) (*ImportResult, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	if exp == nil || strings.TrimSpace(exp.TaskNo) == "" {
		return nil, ErrBadRequest("旧数据缺少 task_no，无法导入")
	}
	if !schemaSupported(exp.SchemaVersion) {
		return nil, NewAPIError(400, CodeUnsupportedSchema,
			"旧数据 schema_version="+exp.SchemaVersion+" 不受支持（当前协议 "+SchemaVersion+"，仅接受主版本 >= 1）",
		)
	}
	scenarioKey := exp.Scenario
	if _, ok := scenarioByKey(scenarioKey); !ok {
		scenarioKey = s.ScenarioKey()
	}
	selection := dedupePreserve(exp.Selection)
	if len(selection) == 0 {
		for _, li := range exp.Items {
			selection = append(selection, li.BizNo)
		}
		selection = dedupePreserve(selection)
	}

	// 关键约定：重跑前生成新任务号；旧任务号只记录在 old_task_no。
	t := s.CreateTask(source, exp.TaskNo, scenarioKey, selection)

	checks := []VersionCheck{}
	for _, li := range exp.Items {
		bizNo := strings.TrimSpace(li.BizNo)
		if bizNo == "" {
			continue
		}
		check := VersionCheck{BizNo: bizNo, ImportedVersion: li.BaseVersion}
		r, ok := s.Record(bizNo)
		if !ok || r.Deleted {
			check.Found = false
			checks = append(checks, check)
			continue
		}
		check.Found = true
		check.CurrentVersion = r.Version
		check.Matched = r.Version == li.BaseVersion
		checks = append(checks, check)

		item, exists := t.Items[bizNo]
		if !exists {
			item = &TaskItem{OwnerType: OwnerTypeRecord, OwnerID: bizNo, BizNo: bizNo}
			t.Items[bizNo] = item
			t.ItemOrder = append(t.ItemOrder, bizNo)
			t.Selection = append(t.Selection, bizNo)
		}
		item.Changes = cloneStringMap(li.Changes)
		// 保留导入时的基线版本，由校验/提交的乐观锁核对真实版本。
		item.BaseVersion = li.BaseVersion
		if _, snap := t.OriginalValues[bizNo]; !snap {
			t.OriginalValues[bizNo] = snapshotFields(r)
			t.OriginalVersions[bizNo] = r.Version
			t.OriginalSelection = append(t.OriginalSelection, bizNo)
		}
	}

	report := RunValidation(s, t)
	t.Report = report
	if report.AllValid {
		t.Phase = PhaseReady
	} else {
		t.Phase = PhaseAwaitingFix
	}
	matched := 0
	for _, c := range checks {
		if c.Matched {
			matched++
		}
	}
	s.appendEvent(t, "import", CodeOK,
		"导入/重放旧批次 "+exp.TaskNo+"：已生成新任务号 "+t.TaskID+
			"，版本核对 "+itoa(matched)+"/"+itoa(len(checks))+" 匹配，校验失败 "+itoa(report.InvalidCount)+" 条", "")

	return &ImportResult{
		Task:            clonePtr(t),
		Report:          clonePtr(report),
		OldTaskNo:       exp.TaskNo,
		NewTaskID:       t.TaskID,
		TaskNoGenerated: true,
		SchemaVersion:   exp.SchemaVersion,
		VersionChecks:   checks,
	}, nil
}

// ReplayOld 从重放服务端归档的旧批次数据（与导入走同一套新任务号+版本核对）。
func (svc *Service) ReplayOld(oldTaskNo string) (*ImportResult, *APIError) {
	oldTaskNo = strings.TrimSpace(oldTaskNo)
	exp, ok := legacyArchive[oldTaskNo]
	if !ok {
		return nil, ErrNotFound(CodeNotFound, "旧批次归档不存在："+oldTaskNo+"；可用：BATCH-OLD-20250115-0007 / BATCH-OLD-20250202-0011")
	}
	return svc.ImportLegacy(&exp, "replay")
}

// LegacySample 返回结构固定的旧数据样例（conflict 控制版本是否过期）。
func LegacySample(conflict bool) LegacyExport { return legacySample(conflict) }

// LegacyArchiveKeys 列出可重放的旧任务号。
func LegacyArchiveKeys() []string {
	keys := make([]string, 0, len(legacyArchive))
	for k := range legacyArchive {
		keys = append(keys, k)
	}
	return keys
}
