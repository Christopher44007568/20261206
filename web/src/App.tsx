import { GroupCard } from "./components/GroupCard";
import { HistoryPanel } from "./components/HistoryPanel";
import { Icon } from "./components/Icons";
import { StubPanel } from "./components/StubPanel";
import { SummaryPanel } from "./components/SummaryPanel";
import { Toast } from "./components/Toast";
import { formatGroupId } from "./domain/repeatingGroups";
import { useStudio } from "./studio/useStudio";

export function App() {
  const studio = useStudio();
  const { groups, summary, actions, deletedSnapshot, reorderStack, readOnlyHistory } = studio;

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Fieldwork 首页">
          <span className="brand-mark" aria-hidden="true">
            <i /><i /><i />
          </span>
          <span className="brand-copy">
            <strong>FIELDWORK</strong>
            <small>FORM ORCHESTRATOR</small>
          </span>
        </a>

        <div className="topbar-title">
          <span className="eyebrow">REPEATING GROUP / 2026</span>
          <h1>重复字段组编排器</h1>
        </div>

        <div className="topbar-actions">
          <span className={`draft-state ${readOnlyHistory ? "is-locked" : ""}`}>
            <span className="draft-state__dot" />
            {readOnlyHistory ? "历史只读 · 编辑继续" : "草稿已同步"}
          </span>
          <button
            type="button"
            className="button button--ghost"
            disabled={!reorderStack.length}
            onClick={actions.undoReorder}
            title="恢复组顺序、焦点与校验状态"
          >
            <Icon name="undo" size={15} /> 撤销重排
            {reorderStack.length ? <span className="button-count">{reorderStack.length}</span> : null}
          </button>
          <button type="button" className="button button--primary" onClick={actions.handleSubmit}>
            校验并提交 <Icon name="arrow" size={15} />
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className="workspace-main" aria-labelledby="groups-title">
          <div className="section-heading">
            <div>
              <span className="eyebrow">REPEATABLE FIELDS</span>
              <h2 id="groups-title">字段分组</h2>
              <p>每个分组拥有稳定 ID、独立校验状态，并支持复制、隐藏、删除与重排。</p>
            </div>
            <div className="section-heading__stats">
              <span><strong>{groups.length}</strong> 分组</span>
              <span><strong>{summary.invalid}</strong> 待修正</span>
              <span><strong>{summary.hidden}</strong> 隐藏</span>
            </div>
          </div>

          {readOnlyHistory ? (
            <div className="inline-readonly" role="status">
              <Icon name="lock" size={14} />
              源对象已删除：历史仅供查看，当前新增、复制、重排与提交仍可继续。
            </div>
          ) : null}

          <div className="list-toolbar">
            <div className="toolbar-cluster">
              <button type="button" className="button button--primary button--compact" onClick={actions.addGroup}>
                <Icon name="plus" size={15} /> 新增分组
              </button>
              <button
                type="button"
                className="button button--outline button--compact"
                disabled={!deletedSnapshot}
                onClick={actions.undoLatestDelete}
              >
                <Icon name="undo" size={15} /> 撤销删除
              </button>
            </div>
            <div className="toolbar-cluster toolbar-cluster--right">
              {deletedSnapshot ? (
                <button
                  type="button"
                  className="snapshot-chip"
                  onClick={actions.undoLatestDelete}
                  title="恢复删除前的完整草稿快照"
                >
                  <Icon name="trash" size={13} />
                  草稿快照 #{formatGroupId(deletedSnapshot.group.id)}
                  <span>可恢复</span>
                </button>
              ) : (
                <span className="snapshot-chip is-empty">
                  <Icon name="clock" size={13} /> 删除前自动保留快照
                </span>
              )}
              {reorderStack.length ? (
                <button type="button" className="text-button" onClick={actions.undoReorder}>
                  <Icon name="undo" size={13} /> 撤销最近重排
                </button>
              ) : null}
            </div>
          </div>

          <div className="group-list" onDragEnd={actions.setDraggingId.bind(null, null)}>
            {groups.map((group, index) => (
              <GroupCard
                key={group.id}
                group={group}
                index={index}
                total={groups.length}
                isDragging={studio.draggingId === group.id}
                isDropTarget={studio.dropTargetId === group.id && studio.draggingId !== group.id}
                onChange={actions.handleFieldChange}
                onBlurField={actions.handleBlurField}
                onDuplicate={actions.handleDuplicate}
                onDelete={actions.handleDelete}
                onToggleHidden={actions.handleToggleHidden}
                onMove={actions.moveByButton}
                onDragStart={actions.setDraggingId}
                onDragOver={actions.setDropTargetId}
                onDrop={actions.handleDrop}
                onDragEnd={() => {
                  actions.setDraggingId(null);
                  actions.setDropTargetId(null);
                }}
                setCardRef={actions.setCardRef}
                setInputRef={actions.setInputRef}
                setControlRef={actions.setControlRef}
              />
            ))}

            {!groups.length ? (
              <div className="empty-groups">
                <span className="empty-groups__icon"><Icon name="layers" size={24} /></span>
                <h3>还没有重复分组</h3>
                <p>新增一个分组，或从接口桩批量导入业务记录。</p>
                <button type="button" className="button button--primary" onClick={actions.addGroup}>
                  <Icon name="plus" size={15} /> 新增第一个分组
                </button>
              </div>
            ) : null}

            {groups.length ? (
              <button type="button" className="add-group-row" onClick={actions.addGroup}>
                <span><Icon name="plus" size={17} /></span>
                新增分组 <small>新稳定 ID · 默认值 · 独立校验</small>
              </button>
            ) : null}
          </div>

          <footer className="main-footer">
            <span><Icon name="id" size={13} /> 校验键：稳定 ID，不使用数组下标</span>
            <span>Tab 顺序与焦点跟随被操作的分组</span>
          </footer>
        </section>

        <aside className="workspace-side" aria-label="检查与接口面板">
          <SummaryPanel summary={summary} hasValidated={studio.hasValidated} onLocateIssue={actions.locateIssue} />
          <HistoryPanel
            source={studio.source}
            history={studio.history}
            readOnly={readOnlyHistory}
            onDeleteSource={actions.handleDeleteSource}
          />
          <StubPanel
            page={studio.stubPage}
            onPageChange={actions.setStubPage}
            busy={studio.stubBusy}
            nextCall={studio.nextCall}
            batchResult={studio.batchResult}
            log={studio.stubLog}
            error={studio.stubError}
            onPull={actions.handlePullNext}
            onBatch={actions.handleBatch}
            onReset={actions.handleResetStub}
          />
        </aside>
      </main>

      {studio.toast ? <Toast toast={studio.toast} onClose={actions.dismissToast} /> : null}
    </div>
  );
}
