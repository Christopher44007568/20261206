import type { BatchResponse, StubCall, StubLogEntry } from "../types";
import { Icon } from "./Icons";

type StubPanelProps = {
  page: number;
  onPageChange: (page: number) => void;
  busy: boolean;
  nextCall: StubCall | null;
  batchResult: BatchResponse | null;
  log: StubLogEntry[];
  error: string | null;
  onPull: () => void;
  onBatch: () => void;
  onReset: () => void;
};

export function StubPanel({
  page,
  onPageChange,
  busy,
  nextCall,
  batchResult,
  log,
  error,
  onPull,
  onBatch,
  onReset,
}: StubPanelProps) {
  return (
    <section className="panel stub-panel" aria-labelledby="stub-title">
      <header className="panel__header">
        <div>
          <span className="eyebrow">GO INTERFACE STUB</span>
          <h2 id="stub-title">顺序接口桩</h2>
        </div>
        <span className="stub-state"><span className="live-dot" /> 已连接</span>
      </header>

      <p className="stub-intro">
        每次调用按顺序返回下一条业务记录。接口返回不会切换当前页面，也不会改变已选分组。
      </p>

      <div className="stub-selector">
        <label htmlFor="stub-page">记录浏览页</label>
        <select
          id="stub-page"
          value={page}
          onChange={(event) => onPageChange(Number(event.target.value))}
        >
          {[1, 2, 3, 4].map((pageNumber) => (
            <option key={pageNumber} value={pageNumber}>第 {pageNumber} 页</option>
          ))}
        </select>
        <span className="page-lock"><Icon name="lock" size={12} /> 接口调用不改变此选择</span>
      </div>

      <div className="stub-actions">
        <button type="button" className="button button--primary button--compact" disabled={busy} onClick={onPull}>
          <Icon name="arrow" size={15} />
          {busy ? "调用中…" : "拉取下一条"}
        </button>
        <button type="button" className="button button--ghost button--compact" disabled={busy} onClick={onBatch}>
          <Icon name="layers" size={15} />
          批量处理 4 条
        </button>
        <button type="button" className="icon-button refresh-button" aria-label="重置接口桩" title="重置调用顺序" onClick={onReset}>
          <Icon name="refresh" size={15} />
        </button>
      </div>

      {error ? (
        <div className="stub-error" role="alert">
          <Icon name="alert" size={14} /> {error}
        </div>
      ) : null}

      {nextCall ? (
        <div className="stub-result">
          <div className="stub-result__head">
            <span className="call-badge">CALL #{String(nextCall.callOrder).padStart(2, "0")}</span>
            <span className="stub-result__remaining">剩余 {nextCall.remaining} 条</span>
          </div>
          <strong>{nextCall.record.displayName}</strong>
          <span className="stub-result__business">{nextCall.record.businessId}</span>
          <div className="stub-result__meta">
            <span>{nextCall.record.email}</span>
            <span>{nextCall.record.role}</span>
          </div>
        </div>
      ) : null}

      {batchResult ? (
        <div className="batch-result">
          <span className="batch-result__title">
            <Icon name="check" size={14} /> 批量调用 #{batchResult.callOrder}
          </span>
          <div className="batch-result__counts">
            <span className="count-pill count-pill--good">新增 {batchResult.created.length}</span>
            <span className="count-pill count-pill--warn">跳过重复 {batchResult.skippedDuplicates.length}</span>
          </div>
          {batchResult.skippedDuplicates.length ? (
            <span className="batch-result__ids">重复业务 ID：{batchResult.skippedDuplicates.join("、")}</span>
          ) : null}
        </div>
      ) : null}

      <div className="call-log">
        <div className="call-log__head">
          <span>调用序列</span>
          <span>页面 {page} · 未切换</span>
        </div>
        {log.length ? (
          <div className="call-log__rows">
            {log.slice(0, 6).map((entry) => (
              <div className="call-row" key={`${entry.mode}-${entry.callOrder}`}>
                <span className="call-row__order">{String(entry.callOrder).padStart(2, "0")}</span>
                <span className="call-row__mode">{entry.mode === "batch" ? "批" : "单"}</span>
                <span className="call-row__id">{entry.businessId}</span>
                <span className={`call-row__state ${entry.duplicate ? "is-duplicate" : ""}`}>
                  {entry.duplicate ? "重复跳过" : entry.mode === "single" ? "已返回" : "已处理"}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty-note">尚未调用接口。调用顺序会记录在这里。</p>
        )}
      </div>
    </section>
  );
}
