import type { GroupField, RepeatingGroup } from "../types";
import { FIELD_LABELS, formatGroupId, validateGroup } from "../domain/repeatingGroups";
import { Icon } from "./Icons";

type GroupCardProps = {
  group: RepeatingGroup;
  index: number;
  total: number;
  isDragging: boolean;
  isDropTarget: boolean;
  onChange: (groupId: string, field: GroupField, value: string) => void;
  onBlurField: (groupId: string) => void;
  onDuplicate: (groupId: string) => void;
  onDelete: (groupId: string) => void;
  onToggleHidden: (groupId: string) => void;
  onMove: (groupId: string, direction: -1 | 1) => void;
  onDragStart: (groupId: string) => void;
  onDragOver: (groupId: string) => void;
  onDrop: (groupId: string) => void;
  onDragEnd: () => void;
  setCardRef: (groupId: string, node: HTMLElement | null) => void;
  setInputRef: (groupId: string, node: HTMLInputElement | null) => void;
  setControlRef: (key: string, node: HTMLButtonElement | null) => void;
};

export function GroupCard({
  group,
  index,
  total,
  isDragging,
  isDropTarget,
  onChange,
  onBlurField,
  onDuplicate,
  onDelete,
  onToggleHidden,
  onMove,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  setCardRef,
  setInputRef,
  setControlRef,
}: GroupCardProps) {
  const liveErrors = validateGroup(group);
  const errorCount = Object.keys(liveErrors).length;
  const state = group.hidden ? "hidden" : errorCount ? "invalid" : "valid";
  const titleId = `group-title-${group.id}`;

  return (
    <article
      ref={(node) => setCardRef(group.id, node)}
      data-group-id={group.id}
      className={[
        "group-card",
        `group-card--${state}`,
        isDragging ? "is-dragging" : "",
        isDropTarget ? "is-drop-target" : "",
      ].join(" ")}
      aria-labelledby={titleId}
      tabIndex={-1}
      onDragOver={(event) => {
        event.preventDefault();
        onDragOver(group.id);
      }}
      onDrop={(event) => {
        event.preventDefault();
        onDrop(group.id);
      }}
    >
      <header className="group-card__header">
        <button
          type="button"
          className="drag-handle"
          draggable
          aria-label={`拖动分组 ${index + 1} 重排`}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", group.id);
            onDragStart(group.id);
          }}
          onDragEnd={onDragEnd}
        >
          <Icon name="grip" size={18} />
        </button>

        <span className="group-index" aria-hidden="true">
          {String(index + 1).padStart(2, "0")}
        </span>

        <div className="group-identity">
          <div className="group-title-row">
            <h3 id={titleId}>{group.values.displayName.trim() || `未命名分组 ${index + 1}`}</h3>
            <span className={`status-dot status-dot--${state}`} />
            <span className={`status-label status-label--${state}`}>
              {state === "hidden" ? "已隐藏" : errorCount ? `${errorCount} 项待修正` : "校验通过"}
            </span>
          </div>
          <div className="group-meta">
            <span className="meta-id" title={`稳定 ID：${group.id}`}>
              <Icon name="id" size={12} /> {formatGroupId(group.id)}
            </span>
            {group.businessId ? (
              <span className="meta-business" title="业务记录 ID">
                <Icon name="database" size={12} /> {group.businessId}
              </span>
            ) : null}
            <span className="meta-source">
              {group.source === "batch" ? "接口导入" : group.source === "duplicate" ? "复制生成" : "手动草稿"}
            </span>
          </div>
        </div>

        <div className="group-actions">
          <div className="move-controls" role="group" aria-label="调整分组顺序">
            <button
              ref={(node) => setControlRef(`${group.id}:move-up`, node)}
              type="button"
              className="icon-button"
              aria-label={`上移分组 ${index + 1}`}
              disabled={index === 0}
              onClick={() => onMove(group.id, -1)}
            >
              <Icon name="up" size={15} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={`下移分组 ${index + 1}`}
              disabled={index === total - 1}
              onClick={() => onMove(group.id, 1)}
            >
              <Icon name="down" size={15} />
            </button>
          </div>
          <span className="action-divider" />
          <button
            type="button"
            className="icon-button"
            aria-label={group.hidden ? `显示分组 ${index + 1}` : `隐藏分组 ${index + 1}`}
            title={group.hidden ? "显示并继续编辑" : "隐藏分组（校验仍进入摘要）"}
            onClick={() => onToggleHidden(group.id)}
          >
            <Icon name={group.hidden ? "eye-off" : "eye"} size={16} />
          </button>
          <button
            ref={(node) => setControlRef(`${group.id}:duplicate`, node)}
            type="button"
            className="icon-button"
            aria-label={`复制分组 ${index + 1}`}
            title="复制为新分组（新稳定 ID，默认值）"
            onClick={() => onDuplicate(group.id)}
          >
            <Icon name="copy" size={16} />
          </button>
          <button
            type="button"
            className="icon-button icon-button--danger"
            aria-label={`删除分组 ${index + 1}`}
            title="删除前保留草稿快照"
            onClick={() => onDelete(group.id)}
          >
            <Icon name="trash" size={16} />
          </button>
        </div>
      </header>

      {group.hidden ? (
        <div className="group-card__collapsed">
          <span>
            <Icon name="eye-off" size={15} /> 已收起编辑区
          </span>
          <p>隐藏不影响提交检查；校验错误仍会出现在提交摘要。</p>
          <button type="button" className="text-button" onClick={() => onToggleHidden(group.id)}>
            展开继续编辑 <Icon name="arrow" size={14} />
          </button>
        </div>
      ) : (
        <div className="group-card__body">
          <Field
            group={group}
            field="displayName"
            placeholder="例如：林野"
            autoFocusRef={setInputRef}
            onChange={onChange}
            onBlurField={onBlurField}
            error={group.errors.displayName}
          />
          <Field
            group={group}
            field="email"
            placeholder="name@company.com"
            type="email"
            onChange={onChange}
            onBlurField={onBlurField}
            error={group.errors.email}
          />
          <div className="field field--role">
            <label htmlFor={`${group.id}-role`}>
              <span>{FIELD_LABELS.role}</span>
            </label>
            <select
              id={`${group.id}-role`}
              value={group.values.role}
              onChange={(event) => onChange(group.id, "role", event.target.value)}
              onBlur={() => onBlurField(group.id)}
            >
              {["客户", "供应商", "合作伙伴", "顾问", "成员"].map((role) => (
                <option key={role} value={role}>{role}</option>
              ))}
            </select>
          </div>
          <Field
            group={group}
            field="note"
            placeholder="可选的协作备注"
            onChange={onChange}
            onBlurField={onBlurField}
            error={group.errors.note}
          />
        </div>
      )}
    </article>
  );
}

function Field({
  group,
  field,
  placeholder,
  type = "text",
  error,
  autoFocusRef,
  onChange,
  onBlurField,
}: {
  group: RepeatingGroup;
  field: GroupField;
  placeholder: string;
  type?: "text" | "email";
  error?: string;
  autoFocusRef?: (groupId: string, node: HTMLInputElement | null) => void;
  onChange: (groupId: string, field: GroupField, value: string) => void;
  onBlurField: (groupId: string) => void;
}) {
  const inputId = `${group.id}-${field}`;
  const errorId = `${inputId}-error`;
  return (
    <div className={`field field--${field} ${error ? "field--invalid" : ""}`}>
      <label htmlFor={inputId}>
        <span>{FIELD_LABELS[field]}</span>
        {field === "note" ? <span className="optional">可选</span> : null}
      </label>
      <input
        ref={autoFocusRef ? (node) => autoFocusRef(group.id, node) : undefined}
        id={inputId}
        type={type}
        value={group.values[field]}
        placeholder={placeholder}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(group.id, field, event.target.value)}
        onBlur={() => onBlurField(group.id)}
      />
      {error ? (
        <span className="field-error" id={errorId} role="alert">
          <Icon name="alert" size={12} /> {error}
        </span>
      ) : null}
    </div>
  );
}
