package main

import (
	"errors"
	"sort"
	"sync"
	"time"
)

// ErrDataServiceUnavailable 模拟 Go 数据服务按业务编号写入时的临时故障。
var ErrDataServiceUnavailable = errors.New("数据服务暂不可用（按业务编号写入失败）")

// MatchReport 描述一轮数据按业务编号匹配既有数据的结果。
type MatchReport struct {
	Round        int      `json:"round"`
	Matched      []string `json:"matched"`
	Inserted     []string `json:"inserted"`
	StableFields bool     `json:"stableFields"`
}

// DataService 是本地测试用的 Go 数据服务：
// 以业务编号 BizNo 为主键匹配数据，跨轮次保持字段 Key/顺序稳定。
type DataService struct {
	mu      sync.Mutex
	records map[string]*Record
	faults  map[string]FaultState
}

func NewDataService() *DataService {
	return &DataService{
		records: map[string]*Record{},
		faults:  map[string]FaultState{},
	}
}

func nowStamp() string { return time.Now().Format("2006-01-02 15:04:05") }

func cloneRecord(r *Record) Record {
	cp := *r
	cp.Values = make(map[string]string, len(r.Values))
	for k, v := range r.Values {
		cp.Values[k] = v
	}
	cp.FieldOrder = append([]string(nil), r.FieldOrder...)
	cp.Deps = append([]Dependency(nil), r.Deps...)
	cp.Placeholders = append([]PlaceholderData(nil), r.Placeholders...)
	return cp
}

// Get 按业务编号读取记录副本。
func (ds *DataService) Get(bizNo string) (Record, bool) {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	r, ok := ds.records[bizNo]
	if !ok {
		return Record{}, false
	}
	return cloneRecord(r), true
}

// ListByBizNos 按给定顺序返回未删除记录副本。
func (ds *DataService) ListByBizNos(bizNos []string) []Record {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	out := make([]Record, 0, len(bizNos))
	for _, b := range bizNos {
		r, ok := ds.records[b]
		if !ok || r.Deleted {
			continue
		}
		out = append(out, cloneRecord(r))
	}
	return out
}

// All 返回全部记录副本（测试与排障用）。
func (ds *DataService) All() []Record {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	out := make([]Record, 0, len(ds.records))
	for _, r := range ds.records {
		out = append(out, cloneRecord(r))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].BizNo < out[j].BizNo })
	return out
}

// UpsertRound 接收新一轮数据：相同业务编号匹配既有记录，
// 保持稳定字段顺序并只合并值；新业务编号插入。
func (ds *DataService) UpsertRound(round int, incoming []Record) MatchReport {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	rep := MatchReport{Round: round, StableFields: true}
	for i := range incoming {
		in := incoming[i]
		in.FieldOrder = canonicalOrder
		if in.Values == nil {
			in.Values = map[string]string{}
		}
		in.Round = round
		// 补齐稳定字段缺失键，保证字段结构稳定。
		for _, k := range canonicalOrder {
			if _, ok := in.Values[k]; !ok {
				in.Values[k] = ""
			}
		}
		if old, ok := ds.records[in.BizNo]; ok {
			matchedOrder := sameStringOrder(old.FieldOrder, canonicalOrder)
			if !matchedOrder {
				rep.StableFields = false
			}
			old.Values = in.Values
			old.FieldOrder = canonicalOrder
			old.Customer = in.Customer
			old.Deps = in.Deps
			old.Placeholders = in.Placeholders
			old.Archived = in.Archived
			old.Deleted = false
			old.Round = round
			old.UpdatedAt = nowStamp()
			rep.Matched = append(rep.Matched, in.BizNo)
		} else {
			r := in
			if r.Version == 0 {
				r.Version = 1
			}
			r.UpdatedAt = nowStamp()
			ds.records[in.BizNo] = &r
			rep.Inserted = append(rep.Inserted, in.BizNo)
		}
	}
	sort.Strings(rep.Matched)
	sort.Strings(rep.Inserted)
	return rep
}

func sameStringOrder(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// MarkDeleted 删除表单批环节中的原始对象（保留墓碑，不再出现在环节列表）。
func (ds *DataService) MarkDeleted(bizNo string) bool {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	r, ok := ds.records[bizNo]
	if !ok {
		return false
	}
	r.Deleted = true
	r.UpdatedAt = nowStamp()
	return true
}

// ResolveDependency 解决一条依赖并回填真实结论、清除占位数据。
func (ds *DataService) ResolveDependency(bizNo, depID, result string) (Record, bool) {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	r, ok := ds.records[bizNo]
	if !ok {
		return Record{}, false
	}
	for i := range r.Deps {
		if r.Deps[i].ID == depID {
			r.Deps[i].Resolved = true
			r.Deps[i].Result = result
		}
	}
	if len(r.Placeholders) > 0 {
		for _, p := range r.Placeholders {
			// 占位数据被真实结论替换，不再作为占位保留。
			if r.Values[p.Field] == p.Value {
				r.Values[p.Field] = result
			}
		}
		r.Placeholders = nil
	}
	r.Version++
	r.UpdatedAt = nowStamp()
	return cloneRecord(r), true
}

// ArmFault 为指定业务编号注入数据服务故障。
func (ds *DataService) ArmFault(bizNo, mode string) {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	ds.faults[bizNo] = FaultState{BizNo: bizNo, Mode: mode}
}

// ClearFault 清除故障注入。
func (ds *DataService) ClearFault(bizNo string) {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	delete(ds.faults, bizNo)
}

// Faults 返回当前故障列表。
func (ds *DataService) Faults() []FaultState {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	out := make([]FaultState, 0, len(ds.faults))
	for _, f := range ds.faults {
		out = append(out, f)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].BizNo < out[j].BizNo })
	return out
}

func (ds *DataService) checkFault(bizNo string) error {
	f, ok := ds.faults[bizNo]
	if !ok {
		return nil
	}
	if f.Mode == "fail-once" {
		delete(ds.faults, bizNo)
	}
	return ErrDataServiceUnavailable
}

// WriteValues 按业务编号写入字段值；写入前经过故障注入检查。
// 返回写入后的记录副本与变更前值快照。
func (ds *DataService) WriteValues(bizNo string, values map[string]string) (Record, map[string]string, error) {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	r, ok := ds.records[bizNo]
	if !ok {
		return Record{}, nil, errors.New("业务编号不存在: " + bizNo)
	}
	if err := ds.checkFault(bizNo); err != nil {
		return cloneRecord(r), nil, err
	}
	before := make(map[string]string, len(values))
	for k, v := range values {
		before[k] = r.Values[k]
		r.Values[k] = v
	}
	r.Version++
	r.UpdatedAt = nowStamp()
	return cloneRecord(r), before, nil
}
