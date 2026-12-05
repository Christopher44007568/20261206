// 批量处理面板：跨步骤字段依赖器的多条记录。
// 后台轮询刷新时，勾选状态、城市选择草稿与焦点均不丢失。
import { getRecords, getOptions, postBatch } from './api.js';

export function createBatchPanel({ state, persist, toast }) {
  const bodyEl = document.getElementById('batch-body');
  const metaEl = document.getElementById('batch-meta');
  const submitBtn = document.getElementById('batch-submit');
  const optionsCache = {}; // region -> string[]
  let records = [];
  let busy = false;

  // 渲染前记录焦点，渲染后恢复：后台刷新不打断用户操作。
  function captureFocus() {
    const el = document.activeElement;
    if (!el || !el.id || !bodyEl.contains(el)) return null;
    return { id: el.id, start: el.selectionStart, end: el.selectionEnd };
  }

  function restoreFocus(saved) {
    if (!saved) return;
    const el = document.getElementById(saved.id);
    if (!el) return;
    el.focus();
    if (saved.start != null && el.setSelectionRange) {
      try { el.setSelectionRange(saved.start, saved.end); } catch { /* 非文本控件 */ }
    }
  }

  async function ensureOptions(region) {
    if (!region || optionsCache[region]) return;
    try {
      const data = await getOptions(region, { retries: 3 });
      optionsCache[region] = data.options;
    } catch { /* 行内会展示重试入口 */ }
  }

  function row(rec) {
    const tr = document.createElement('tr');

    const tdCheck = document.createElement('td');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.id = `batch-check-${rec.id}`;
    check.checked = Boolean(state.batch.selected[rec.id]);
    check.addEventListener('change', () => {
      state.batch.selected[rec.id] = check.checked;
      persist();
    });
    tdCheck.appendChild(check);
    tr.appendChild(tdCheck);

    const tdTitle = document.createElement('td');
    tdTitle.textContent = `${rec.id} · ${rec.title}`;
    tr.appendChild(tdTitle);

    const tdRegion = document.createElement('td');
    tdRegion.textContent = rec.region;
    tr.appendChild(tdRegion);

    const tdCity = document.createElement('td');
    const sel = document.createElement('select');
    sel.id = `batch-city-${rec.id}`;
    const opts = optionsCache[rec.region];
    sel.append(new Option(opts ? '（请选择）' : '选项加载中…', ''));
    for (const o of opts || []) sel.append(new Option(o, o));
    const draft = state.batch.cities[rec.id] || '';
    if (draft && opts && !opts.includes(draft)) {
      sel.append(new Option(`${draft}（待重新校验）`, draft));
    }
    sel.value = draft;
    sel.addEventListener('change', () => {
      state.batch.cities[rec.id] = sel.value;
      delete state.batch.results[rec.id];
      persist();
      render();
    });
    tdCity.appendChild(sel);
    if (!opts) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'ghost';
      retry.textContent = '重试加载';
      retry.id = `batch-retry-${rec.id}`;
      retry.addEventListener('click', async () => {
        await ensureOptions(rec.region);
        render();
      });
      tdCity.appendChild(retry);
    }
    tr.appendChild(tdCity);

    const tdRes = document.createElement('td');
    const res = state.batch.results[rec.id];
    if (res) {
      const span = document.createElement('span');
      span.className = `result ${res.ok ? 'ok' : 'fail'}`;
      span.textContent = res.ok ? '处理成功' : `失败：${res.reason}`;
      tdRes.appendChild(span);
    }
    tr.appendChild(tdRes);
    return tr;
  }

  function render() {
    const saved = captureFocus();
    bodyEl.innerHTML = '';
    for (const rec of records) bodyEl.appendChild(row(rec));
    restoreFocus(saved);
  }

  async function refresh() {
    try {
      const data = await getRecords();
      records = data.records;
      await Promise.all(records.map((r) => ensureOptions(r.region)));
      metaEl.textContent = `最近后台刷新：${new Date(data.serverTime).toLocaleTimeString()}（草稿与焦点已保留）`;
      render();
    } catch (err) {
      metaEl.textContent = `后台刷新失败：${err.message}（保留现有草稿，下轮重试）`;
    }
  }

  async function submit() {
    if (busy) return;
    const items = records
      .filter((r) => state.batch.selected[r.id])
      .map((r) => ({ recordId: r.id, region: r.region, city: state.batch.cities[r.id] || '' }));
    if (items.length === 0) {
      toast('请先勾选需要批量处理的记录');
      return;
    }
    busy = true;
    submitBtn.disabled = true;
    try {
      const data = await postBatch(items, {
        retries: 3,
        onRetry: (n, reason) => toast(`批量提交失败（第${n}次）：${reason}，正在重试…`),
      });
      for (const res of data.results) {
        state.batch.results[res.recordId] = res.ok ? { ok: true } : { ok: false, reason: res.reason };
        if (res.ok) {
          delete state.batch.selected[res.recordId];
          delete state.batch.cities[res.recordId];
        }
      }
      persist();
      render();
      const failed = data.results.filter((r) => !r.ok);
      toast(failed.length === 0
        ? '批量处理全部成功'
        : `批量处理完成：${data.results.length - failed.length} 成功，${failed.length} 失败（原因见列表）`);
    } catch (err) {
      toast(`批量提交最终失败：${err.message}（选择草稿已保留，可再次提交）`);
    } finally {
      busy = false;
      submitBtn.disabled = false;
    }
  }

  submitBtn.addEventListener('click', submit);
  refresh();
  setInterval(refresh, 5000); // 后台刷新

  return { refresh };
}
