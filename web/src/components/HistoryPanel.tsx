import type { ActivityEvent, ActivityKind, SourceObject } from "../types";
import { formatGroupId } from "../domain/repeatingGroups";
import { Icon, type IconName } from "./Icons";

const ACTIVITY_ICON: Record<ActivityKind, IconName> = {
  create: "plus",
  duplicate: "copy",
  delete: "trash",
  restore: "undo",
  reorder: "layers",
  "undo-reorder": "undo",
  validate: "check",
  hide: "eye-off",
  show: "eye",
  batch: "database",
  "stub-pull": "arrow",
  "source-delete": "lock",
};

const ACTIVITY_TONE: Partial<Record<ActivityKind, string>> = {
  delete: "danger",
  "source-delete": "locked",
  hide: "muted",
  "stub-pull": "accent",
  batch: "accent",
  "undo-reorder": "success",
};

type HistoryPanelProps = {
  source: SourceObject;
  history: ActivityEvent[];
  readOnly: boolean;
  onDeleteSource: () => void;
};

export function HistoryPanel({ source, history, readOnly, onDeleteSource }: HistoryPanelProps) {
  return (
    <section className={`panel history-panel ${readOnly ? "is-readonly" : ""}`} aria-labelledby="history-title">
      <header className="panel__header">
        <div>
          <span className="eyebrow">ORCHESTRATOR</span>
          <h2 id="history-title">编排历史</h2>
        </div>
        <span className={`source-state ${readOnly ? "is-locked" : ""}`}>
          <Icon name={readOnly ? "lock" : "spark"} size={13} />
          {readOnly ? "只读" : "实时"}
        </span>
      </header>

      <div className="source-card">
        <div className="source-card__mark">
          <Icon name="database" size={18} />
        </div>
        <div className="source-card__body">
          <div className="source-card__row">
            <strong>{source.name}</strong>
            <span className="source-code">{source.code}</span>
          </div>
          <span className="source-card__hint">
            {readOnly ? "源对象已删除，历史事件仅供查看" : "历史事件随编排操作实时写入"}
          </span>
        </div>
        {readOnly ? (
          <span className="source-deleted-tag"><Icon name="lock" size={12} /> 已删除</span>
        ) : (
          <button type="button" className="source-delete" onClick={onDeleteSource}>
            删除源对象
          </button>
        )}
      </div>

      {readOnly ? (
        <div className="readonly-banner" role="status">
          <Icon name="lock" size={15} />
          <span>
            历史已锁定为只读。重复字段组的当前编辑、重排与提交<strong>仍可继续</strong>。
          </span>
        </div>
      ) : null}

      <div className="history-feed" role="feed" aria-label="编排活动历史">
        {history.length ? (
          history.map((event) => (
            <article
              className={`history-item ${readOnly ? "is-frozen" : ""} ${ACTIVITY_TONE[event.kind] ? `history-item--${ACTIVITY_TONE[event.kind]}` : ""}`}
              key={event.id}
              aria-posinset={history.indexOf(event) + 1}
              aria-setsize={history.length}
            >
              <span className="history-item__icon">
                <Icon name={ACTIVITY_ICON[event.kind]} size={14} />
              </span>
              <div className="history-item__body">
                <div className="history-item__title">
                  <strong>{event.title}</strong>
                  {readOnly ? <Icon name="lock" size={11} className="history-lock" /> : null}
                </div>
                <span className="history-item__detail">{event.detail}</span>
                <div className="history-item__meta">
                  <span>{formatRelativeTime(event.createdAt)}</span>
                  {event.groupId ? (
                    <span className="history-id">#{formatGroupId(event.groupId)}</span>
                  ) : null}
                  {event.sourceObjectId ? <span>源对象</span> : null}
                </div>
              </div>
            </article>
          ))
        ) : (
          <p className="empty-note">还没有编排活动。</p>
        )}
      </div>
    </section>
  );
}

function formatRelativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 10) {
    return "刚刚";
  }
  if (seconds < 60) {
    return `${seconds} 秒前`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} 分钟前`;
  }
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(timestamp);
}
