package main

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

type JobLog struct {
	At      time.Time `json:"at"`
	Stage   string    `json:"stage"`
	Message string    `json:"message"`
}

type JobRequest struct {
	Mode           string   `json:"mode"`
	OperationID    string   `json:"operationId"`
	Entry          string   `json:"entry"`
	Root           string   `json:"root"`
	ReplacementIDs []string `json:"replacementIds"`
	FaultPath      string   `json:"faultPath"`
	StageDelayMS   int      `json:"stageDelayMs"`
}

type JobDTO struct {
	ID             string          `json:"id"`
	Mode           string          `json:"mode"`
	OperationID    string          `json:"operationId"`
	Entry          string          `json:"entry"`
	Root           string          `json:"root"`
	FaultPath      string          `json:"faultPath"`
	Status         string          `json:"status"`
	Stage          string          `json:"stage"`
	Progress       int             `json:"progress"`
	CreatedAt      time.Time       `json:"createdAt"`
	UpdatedAt      time.Time       `json:"updatedAt"`
	Logs           []JobLog        `json:"logs"`
	Report         *ScanReport     `json:"report,omitempty"`
	ImportResult   *ImportResponse `json:"importResult,omitempty"`
	Fault          *Fault          `json:"fault,omitempty"`
	OptionalResult map[string]any  `json:"optionalResult,omitempty"`
}

type Job struct {
	mu             sync.Mutex
	id             string
	mode           string
	operationID    string
	entry          string
	root           string
	faultPath      string
	status         string
	stage          string
	progress       int
	createdAt      time.Time
	updatedAt      time.Time
	logs           []JobLog
	report         *ScanReport
	importResult   *ImportResponse
	fault          *Fault
	optionalResult map[string]any
	cancel         context.CancelFunc
}

type JobManager struct {
	mu   sync.Mutex
	jobs map[string]*Job
	seq  int
	app  *App
}

func NewJobManager(app *App) *JobManager {
	return &JobManager{jobs: map[string]*Job{}, app: app}
}

func (m *JobManager) Create(req JobRequest) JobDTO {
	req.Mode = normalizeJobMode(req.Mode)
	req.Entry = normalizeEntry(req.Entry)
	if req.Root == "" {
		req.Root = DefaultRoot()
	}
	req.OperationID = ensureOperationID("JOBOP", req.OperationID)
	if req.StageDelayMS <= 0 {
		req.StageDelayMS = 220
	}
	m.mu.Lock()
	m.seq++
	id := fmt.Sprintf("JOB-%06d", m.seq)
	m.mu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	now := time.Now()
	job := &Job{
		id: id, mode: req.Mode, operationID: req.OperationID, entry: req.Entry,
		root: req.Root, faultPath: req.FaultPath, status: "queued", stage: "created",
		createdAt: now, updatedAt: now, logs: []JobLog{{At: now, Stage: "created", Message: "任务已创建，可独立取消"}},
		cancel: cancel,
	}
	m.mu.Lock()
	m.jobs[id] = job
	m.mu.Unlock()
	go m.run(ctx, job, req)
	return job.DTO()
}

func normalizeJobMode(mode string) string {
	if mode == "import" {
		return "import"
	}
	return "preview"
}

func (m *JobManager) Get(id string) (JobDTO, bool) {
	m.mu.Lock()
	job, ok := m.jobs[id]
	m.mu.Unlock()
	if !ok {
		return JobDTO{}, false
	}
	return job.DTO(), true
}

func (m *JobManager) Cancel(id string) (JobDTO, bool) {
	m.mu.Lock()
	job, ok := m.jobs[id]
	m.mu.Unlock()
	if !ok {
		return JobDTO{}, false
	}
	job.mu.Lock()
	terminal := job.status == "succeeded" || job.status == "failed" || job.status == "canceled"
	if !terminal {
		job.addLogLocked("cancel", "收到取消请求，正在停止当前阶段")
		job.status = "canceling"
		job.updatedAt = time.Now()
		job.cancel()
	}
	dto := job.dtoLocked()
	job.mu.Unlock()
	return dto, true
}

func (m *JobManager) Reset() {
	m.mu.Lock()
	jobs := make([]*Job, 0, len(m.jobs))
	for _, job := range m.jobs {
		jobs = append(jobs, job)
	}
	m.jobs = map[string]*Job{}
	m.seq = 0
	m.mu.Unlock()
	for _, job := range jobs {
		job.cancel()
	}
}

func (m *JobManager) run(ctx context.Context, job *Job, req JobRequest) {
	job.setRunning("scan", 12, "开始扫描本地组件样式")
	if !waitContext(ctx, req.StageDelayMS) {
		job.markCanceled("扫描阶段被独立取消")
		return
	}
	job.setRunning("analyze", 42, "生成属性映射与语法差异")
	if !waitContext(ctx, req.StageDelayMS) {
		job.markCanceled("分析阶段被独立取消")
		return
	}
	if req.Mode == "import" {
		job.setRunning("commit", 72, "执行原子导入与变更台账")
		if !waitContext(ctx, req.StageDelayMS) {
			job.markCanceled("提交阶段被独立取消")
			return
		}
		response, _, err := m.app.ImportContext(ctx, ImportRequest{
			OperationID:    req.OperationID,
			Entry:          req.Entry,
			Root:           req.Root,
			ReplacementIDs: req.ReplacementIDs,
			FaultPath:      req.FaultPath,
		})
		if err != nil {
			job.markError(ctx, err, "导入任务失败，目标文件未发生未校验写入")
			return
		}
		job.setImportResult(response)
		job.markSucceeded("导入任务完成：" + fmt.Sprintf("%d 条替换 / %d 个文件", response.AppliedCount, response.FileCount))
		return
	}

	envelope, _, err := m.app.PreviewContext(ctx, PreviewRequest{
		OperationID: req.OperationID,
		Entry:       req.Entry,
		Root:        req.Root,
		FaultPath:   req.FaultPath,
	})
	if err != nil {
		job.markError(ctx, err, "预览任务沿故障路径返回失败结果")
		return
	}
	job.setReport(envelope.Report)
	job.markSucceeded("预览任务完成：" + fmt.Sprintf("%d 个文件 / %d 条替换", envelope.Report.Summary.Files, envelope.Report.Summary.Replacements))
}

func waitContext(ctx context.Context, ms int) bool {
	timer := time.NewTimer(time.Duration(ms) * time.Millisecond)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (j *Job) setRunning(stage string, progress int, message string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.status = "running"
	j.stage = stage
	j.progress = progress
	j.updatedAt = time.Now()
	j.addLogLocked(stage, message)
}

func (j *Job) addLogLocked(stage, message string) {
	j.logs = append(j.logs, JobLog{At: time.Now(), Stage: stage, Message: message})
}

func (j *Job) markSucceeded(message string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.status = "succeeded"
	j.stage = "done"
	j.progress = 100
	j.updatedAt = time.Now()
	j.addLogLocked("done", message)
}

func (j *Job) markCanceled(message string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.status = "canceled"
	j.stage = "canceled"
	j.progress = 0
	j.updatedAt = time.Now()
	j.addLogLocked("cancel", message)
}

func (j *Job) markError(ctx context.Context, err error, fallback string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if ctx.Err() != nil || errors.Is(err, context.Canceled) {
		j.status = "canceled"
		j.stage = "canceled"
		j.updatedAt = time.Now()
		j.addLogLocked("cancel", "任务上下文已取消")
		return
	}
	j.status = "failed"
	j.stage = "failed"
	j.progress = 0
	j.updatedAt = time.Now()
	fault := &Fault{Code: "job_failed", Message: fallback}
	if f, ok := err.(*Fault); ok {
		fault = f
	} else if err != nil {
		fault.Message = err.Error()
	}
	j.fault = fault
	j.optionalResult = map[string]any{
		"cancellable": true,
		"faultPath":   j.faultPath,
		"operationId": j.operationID,
		"note":        "故障路径保留结构化失败结果；可通过取消接口独立停止其他任务",
	}
	j.addLogLocked("failed", fault.Message)
}

func (j *Job) setReport(report *ScanReport) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.report = report
}

func (j *Job) setImportResult(result *ImportResponse) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.importResult = result
}

func (j *Job) DTO() JobDTO {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.dtoLocked()
}

func (j *Job) dtoLocked() JobDTO {
	logs := append([]JobLog(nil), j.logs...)
	return JobDTO{
		ID: j.id, Mode: j.mode, OperationID: j.operationID, Entry: j.entry,
		Root: j.root, FaultPath: j.faultPath, Status: j.status, Stage: j.stage,
		Progress: j.progress, CreatedAt: j.createdAt, UpdatedAt: j.updatedAt,
		Logs: logs, Report: j.report, ImportResult: j.importResult, Fault: j.fault,
		OptionalResult: j.optionalResult,
	}
}
