package formdraft

import (
	"crypto/rand"
	"encoding/hex"
	"sync"
	"sync/atomic"
	"time"
)

// FormDraftDiffer 是“表单草稿差异器”接口桩。
// 实现必须保证：并发请求之间返回不同实例；Compare 只读，不覆盖任何草稿。
type FormDraftDiffer interface {
	// InstanceID 返回该实例的唯一标识，便于核对来源。
	InstanceID() string
	// Compare 生成两版草稿的差异报告，绝不修改入参草稿。
	Compare(base, other Draft) Report
	// Audit 返回该实例上发生过的比较审计记录（按时间顺序）。
	Audit() []AuditRecord
}

// AuditRecord 是单次比较的可核对依据。
type AuditRecord struct {
	InstanceID     string    `json:"instanceId"`
	RequestID      string    `json:"requestId"`
	At             time.Time `json:"at"`
	BaseVersion    string    `json:"baseVersion"`
	OtherVersion   string    `json:"otherVersion"`
	BaseChecksum   string    `json:"baseChecksum"`
	OtherChecksum  string    `json:"otherChecksum"`
	ReportChecksum string    `json:"reportChecksum"`
}

type differ struct {
	instanceID string
	requestSeq atomic.Uint64

	mu      sync.Mutex
	records []AuditRecord
}

func (d *differ) InstanceID() string { return d.instanceID }

func (d *differ) Compare(base, other Draft) Report {
	// 防御性克隆：比较期间外部若仍在修改原草稿，也不会污染报告。
	baseSnap := base.Clone()
	otherSnap := other.Clone()

	seq := d.requestSeq.Add(1)
	requestID := d.instanceID + "-req-" + itoa(seq)
	report := compare(d.instanceID, requestID, baseSnap, otherSnap)

	d.mu.Lock()
	d.records = append(d.records, AuditRecord{
		InstanceID:     d.instanceID,
		RequestID:      requestID,
		At:             report.GeneratedAt,
		BaseVersion:    report.BaseVersion,
		OtherVersion:   report.OtherVersion,
		BaseChecksum:   report.BaseChecksum,
		OtherChecksum:  report.OtherChecksum,
		ReportChecksum: report.Checksum,
	})
	d.mu.Unlock()
	return report
}

func (d *differ) Audit() []AuditRecord {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := make([]AuditRecord, len(d.records))
	copy(out, d.records)
	return out
}

// DifferFactory 为每个请求生成独立的差异器实例。
type DifferFactory struct {
	instanceSeq atomic.Uint64
	mu          sync.Mutex
	instances   map[string]*differ
}

// NewDifferFactory 创建工厂。
func NewDifferFactory() *DifferFactory {
	return &DifferFactory{instances: map[string]*differ{}}
}

// NewInstance 返回一个全新、带唯一 ID 的差异器实例。
// 并发调用绝不会返回同一个实例。
func (f *DifferFactory) NewInstance() FormDraftDiffer {
	seq := f.instanceSeq.Add(1)
	id := newInstanceID(seq)
	inst := &differ{instanceID: id}
	f.mu.Lock()
	f.instances[id] = inst
	f.mu.Unlock()
	return inst
}

// Lookup 按实例 ID 取回差异器，找不到返回 false。
func (f *DifferFactory) Lookup(instanceID string) (FormDraftDiffer, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	inst, ok := f.instances[instanceID]
	if !ok {
		return nil, false
	}
	return inst, true
}

func newInstanceID(seq uint64) string {
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	return "differ-" + itoa(seq) + "-" + hex.EncodeToString(buf)
}

func itoa(n uint64) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
