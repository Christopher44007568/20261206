import type { SubmissionSummary } from "../types";
import { Icon } from "./Icons";

type SummaryPanelProps = {
  summary: SubmissionSummary;
  hasValidated: boolean;
  onLocateIssue: (groupId: string) => void;
};

export function SummaryPanel({ summary, hasValidated, onLocateIssue }: SummaryPanelProps) {
  const issueCount = summary.issues.length;

  return (
    <section className="panel summary-panel" aria-labelledby="summary-title">
      <header className="panel__header">
        <div>
          <span className="eyebrow">SUBMISSION CHECK</span>
          <h2 id="summary-title">提交摘要</h2>
        </div>
        <span className={`summary-state ${summary.canSubmit ? "is-ready" : "is-blocked"}`}>
          <Icon name={summary.canSubmit ? "check" : "alert"} size={14} />
          {summary.canSubmit ? "可提交" : "待修正"}
        </span>
      </header>

      <div className="summary-stats">
        <div className="summary-stat">
          <span className="summary-stat__value">{summary.total}</span>
          <span className="summary-stat__label">全部分组</span>
        </div>
        <div className="summary-stat">
          <span className="summary-stat__value summary-stat__value--good">{summary.valid}</span>
          <span className="summary-stat__label">校验通过</span>
        </div>
        <div className="summary-stat">
          <span className="summary-stat__value summary-stat__value--warn">{summary.invalid}</span>
          <span className="summary-stat__label">需修正</span>
        </div>
        <div className="summary-stat">
          <span className="summary-stat__value summary-stat__value--muted">{summary.hidden}</span>
          <span className="summary-stat__label">隐藏组</span>
        </div>
      </div>

      <div className="summary-coverage">
        <span className="progress-track" aria-hidden="true">
          <span
            className="progress-fill"
            style={{ width: `${summary.total ? (summary.valid / summary.total) * 100 : 0}%` }}
          />
        </span>
        <span>
          {summary.hidden
            ? `${summary.hidden} 个隐藏分组仍参与检查`
            : "隐藏分组也会保留在检查范围"}
        </span>
      </div>

      {issueCount ? (
        <div className="issue-list" aria-label="待修正问题">
          {summary.issues.map((issue) => (
            <div className="issue" key={issue.groupId}>
              <span className="issue__icon"><Icon name="alert" size={15} /></span>
              <div className="issue__body">
                <div className="issue__title">
                  <strong>{issue.groupLabel}</strong>
                  {issue.hidden ? <span className="mini-tag">隐藏组</span> : null}
                </div>
                <span>{issue.fields.join(" · ")}</span>
              </div>
              <button
                type="button"
                className="text-button issue__locate"
                onClick={() => onLocateIssue(issue.groupId)}
              >
                定位 <Icon name="arrow" size={13} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className={`summary-empty ${hasValidated ? "is-success" : ""}`}>
          <span className="summary-empty__icon">
            <Icon name={hasValidated ? "check" : "layers"} size={18} />
          </span>
          <div>
            <strong>{summary.total ? "所有分组均可提交" : "还没有重复分组"}</strong>
            <p>
              {summary.total
                ? hasValidated
                  ? "校验已完成，隐藏分组也通过了检查。"
                  : "点击提交时会对所有分组重新校验。"
                : "新增第一个分组后，摘要会实时更新。"}
            </p>
          </div>
        </div>
      )}
      <p className="summary-footnote">
        校验结果按稳定 ID 绑定，重排不会改变所属分组的错误状态。
      </p>
    </section>
  );
}
