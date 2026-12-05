(function () {
  'use strict';
  const { escapeHtml: esc, display, fmtTime } = window.AppUI;

  const snapshotStatus = {
    ready: ['badge-ready', '已创建待重置/失败回滚'],
    reset: ['badge-reset', '已用于重置，可撤销'],
    undone: ['badge-undone', '已撤销恢复'],
  };

  function renderSnapshots(snapshots) {
    const root = document.getElementById('snapshot-list');
    if (!snapshots.length) {
      root.innerHTML = '<p class="hint">尚未创建快照。打开重置预览并确认后，这里会追加记录。</p>';
      return;
    }
    root.innerHTML = snapshots.slice().reverse().map((snap) => {
      const [badgeClass, label] = snapshotStatus[snap.status] || ['badge-ready', snap.status];
      const counts = snap.inventory?.summary || {};
      return `<article class="snapshot-item">
        <div class="snapshot-top">
          <span class="snapshot-id">${esc(snap.id)}</span>
          <span class="badge ${badgeClass}">${esc(label)}</span>
        </div>
        <div class="snapshot-meta">${fmtTime(snap.createdAt)} · 可见 ${counts.visibleFields || 0} · 隐藏 ${counts.hiddenFields || 0} · 行 ${counts.groupRows || 0} · 附件 ${counts.attachments || 0}</div>
        <div class="button-row">
          ${snap.status === 'reset' ? `<button type="button" class="btn btn-primary small" data-action="undo-snapshot" data-id="${esc(snap.id)}">撤销并恢复</button>` : ''}
          <span class="hint">第 ${snap.resetCount || 0} 次重置使用</span>
        </div>
      </article>`;
    }).join('');
  }

  function renderSimInstance(payload) {
    const instance = payload.instance || payload;
    const root = document.getElementById('sim-result');
    root.innerHTML = `<table class="data"><thead><tr><th>#</th><th>instanceId</th><th>seq</th><th>requestId</th><th>时间</th></tr></thead>
      <tbody><tr><td>${instance.sequence}</td><td class="mono">${esc(instance.instanceId)}</td><td>${instance.sequence}</td><td class="mono">${esc(instance.requestId)}</td><td>${fmtTime(instance.createdAt)}</td></tr></tbody></table>`;
    document.getElementById('sim-summary').innerHTML = '<span class="badge badge-ok">已获得新实例</span>';
  }

  function renderSimBatch(result) {
    const root = document.getElementById('sim-result');
    const summary = document.getElementById('sim-summary');
    summary.innerHTML = result.allDistinct
      ? `<span class="badge badge-ok">${result.requested} 个并发请求返回 ${result.uniqueIds} 个不同实例</span>`
      : `<span class="badge badge-bad">实例重复：${result.uniqueIds}/${result.requested}</span>`;
    root.innerHTML = `<table class="data"><thead><tr><th>#</th><th>实例 ID</th><th>序号</th><th>请求 ID</th><th>随机凭证</th></tr></thead>
      <tbody>${result.instances.map((item) => `<tr>
        <td>${item.sequence}</td><td class="mono">${esc(item.instanceId)}</td><td>${item.sequence}</td>
        <td class="mono">${esc(item.requestId)}</td><td class="mono">${esc(item.nonce.slice(0, 12))}</td>
      </tr>`).join('')}</tbody></table>`;
  }

  function renderRework(state) {
    const basis = state.basis || {};
    document.getElementById('rework-basis').innerHTML = [
      ['对象', basis.objectId || state.objectId],
      ['版本', String(basis.version ?? state.version)],
      ['当前检查点', basis.checkpointId || state.checkpointId],
      ['依据哈希', basis.basisHash || '—'],
      ['已确认选择', (basis.confirmedKeys || []).join('、') || '无'],
      ['归档数', String((basis.archiveIds || []).length)],
    ].map(([label, value]) => `<div class="basis-cell"><span>${esc(label)}</span><strong>${esc(display(value))}</strong></div>`).join('');

    document.getElementById('checkpoint-list').innerHTML = state.checkpoints.map((cp) => `
      <article class="checkpoint-item">
        <div class="item-head">
          <div><div class="item-title">${esc(cp.label)}</div><div class="mono">${esc(cp.id)} · ${fmtTime(cp.createdAt)}</div></div>
          <button type="button" class="btn btn-secondary small" data-action="restore-checkpoint" data-id="${esc(cp.id)}">返回此检查点</button>
        </div>
        <div class="hint">${cp.selections.length} 项选择；返回前会归档当前旧结果，已确认选择保持锁定。</div>
      </article>`).join('');

    document.getElementById('archive-list').innerHTML = state.archives.slice().reverse().map((arc) => `
      <article class="archive-item">
        <div class="item-head"><strong>${esc(arc.id)}</strong><span class="badge badge-ready">已归档</span></div>
        <div class="mono">${esc(arc.sourceCheckpointId)} → ${esc(arc.targetCheckpointId)}</div>
        <div class="hint">${esc(arc.reason)} · v${arc.version} · ${fmtTime(arc.archivedAt)} · ${arc.selections.length} 项结果</div>
      </article>`).join('');

    document.getElementById('selection-list').innerHTML = state.selections.map((sel) => `
      <article class="selection-item">
        <div class="item-head">
          <div><strong>${esc(sel.label)}</strong> <span class="mono">${esc(sel.key)}</span></div>
          <span class="badge ${sel.status === 'confirmed' ? 'badge-undone' : 'badge-ready'}">${sel.status === 'confirmed' ? '已确认锁定' : '草稿'}</span>
        </div>
        <div class="mono">${esc(sel.value)}</div>
        <div class="hint">版本 ${sel.revision}${sel.confirmedAt ? ` · 确认于 ${fmtTime(sel.confirmedAt)}` : ''}</div>
        ${sel.status !== 'confirmed' ? `<button type="button" class="btn btn-primary small" data-action="confirm-selection" data-key="${esc(sel.key)}">确认选择</button>` : ''}
      </article>`).join('');

    document.getElementById('event-list').innerHTML = state.events.slice().reverse().slice(0, 30).map((evt) => `
      <div class="event-item"><span class="mono">${fmtTime(evt.at)}</span> · ${esc(evt.message)}</div>`).join('');

    document.getElementById('main-base').textContent = state.version;
    document.getElementById('note-base').textContent = state.version;
  }

  window.PanelView = { renderSnapshots, renderSimInstance, renderSimBatch, renderRework };
})();
