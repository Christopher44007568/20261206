import { SampleApiClient } from './api-client.js';
import { BrowserStage } from './app.js';

const baseUrl = window.location.origin;
const stage = new BrowserStage({
  apiClient: new SampleApiClient(baseUrl),
  storage: window.localStorage,
  historyConfig: { mergeWindowMs: 1000 }
});

const els = {
  filter: document.querySelector('#filter-input'),
  apply: document.querySelector('#apply-filter'),
  back: document.querySelector('#back-btn'),
  forward: document.querySelector('#forward-btn'),
  close: document.querySelector('#close-btn'),
  reenter: document.querySelector('#reenter-btn'),
  prev: document.querySelector('#prev-page'),
  next: document.querySelector('#next-page'),
  pageNum: document.querySelector('#page-num'),
  rows: document.querySelector('#rows'),
  history: document.querySelector('#history-list'),
  apiVersion: document.querySelector('#api-version'),
  selectionCount: document.querySelector('#selection-count'),
  status: document.querySelector('#status')
};

function setStatus(message, isError = false) {
  els.status.textContent = message;
  els.status.style.color = isError ? '#b91c1c' : '#6b7280';
}

function render() {
  els.pageNum.textContent = String(stage.page);
  els.apiVersion.textContent = stage.apiVersion ?? '未知';
  els.selectionCount.textContent = String(stage.selection.count);
  els.back.disabled = !stage.history.canBack;
  els.forward.disabled = !stage.history.canForward;

  els.rows.innerHTML = '';
  for (const record of stage.store.list()) {
    const tr = document.createElement('tr');
    if (stage.selection.isSelected(record.id)) tr.classList.add('selected');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = stage.selection.isSelected(record.id);
    checkbox.addEventListener('change', () => {
      stage.toggleSelection(record.id);
      stage.close();
      render();
    });

    tr.append(
      cell(checkbox),
      cell(record.id),
      cell(record.name),
      cell(record.city ?? '—'),
      cell(String(record.score ?? '—'))
    );

    const editCell = document.createElement('td');
    const editBtn = document.createElement('button');
    editBtn.textContent = '改名';
    editBtn.addEventListener('click', async () => {
      const name = window.prompt('新名称（同记录连续编辑会合并历史）', record.name);
      if (name === null) return;
      await stage.editRecord(record.id, { name });
      setStatus(`已编辑 ${record.id}`);
      render();
    });
    editCell.append(editBtn);
    tr.append(editCell);
    els.rows.append(tr);
  }

  els.history.innerHTML = '';
  for (const entry of stage.history.entries()) {
    const li = document.createElement('li');
    if (entry.current) li.classList.add('current');
    const tag = document.createElement('span');
    tag.className = `tag ${entry.type}`;
    tag.textContent = entry.type;
    const label = document.createElement('span');
    label.textContent = describeState(entry.state, entry.key);
    li.append(tag, label);
    li.addEventListener('click', () => {
      run(() => stage.goToEntry(entry.id));
    });
    els.history.append(li);
  }
}

function cell(content) {
  const td = document.createElement('td');
  if (content instanceof Node) td.append(content);
  else td.textContent = content;
  return td;
}

function describeState(state, key) {
  if (state.edited) return `编辑 ${key || state.edited}`;
  const filter = state.filter ? `筛选“${state.filter}”` : '无筛选';
  return `${filter} · 第 ${state.page} 页`;
}

async function run(action) {
  try {
    await action();
  } catch (error) {
    setStatus(`请求失败，项目保持不动：${error.message}`, true);
  }
  render();
}

els.filter.addEventListener('input', () => stage.setFilterInput(els.filter.value));
els.apply.addEventListener('click', () =>
  run(async () => {
    const result = await stage.applyFilter();
    setStatus(result.deduped ? '相同条件，未新增历史节点' : '筛选已应用');
  })
);
els.filter.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') els.apply.click();
});

els.back.addEventListener('click', () => run(() => stage.back()));
els.forward.addEventListener('click', () => run(() => stage.forward()));
els.prev.addEventListener('click', () => run(() => stage.goToPage(stage.page - 1)));
els.next.addEventListener('click', () => run(() => stage.goToPage(stage.page + 1)));

els.close.addEventListener('click', () => {
  stage.close();
  setStatus('模块已关闭，快照已保存');
});

els.reenter.addEventListener('click', () =>
  run(async () => {
    const result = await stage.enter();
    els.filter.value = stage.appliedFilter;
    setStatus(result.restored ? `已恢复快照（revision ${result.revision}）` : '无可用快照，重新初始化');
  })
);

run(async () => {
  const result = await stage.enter();
  els.filter.value = stage.appliedFilter;
  setStatus(result.restored ? '重入并恢复了上次会话' : '新会话已就绪');
});
