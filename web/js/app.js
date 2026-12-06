import { validateForm } from './validator.js';
import { mapToSelection } from './position.js';
import { CompositionController, Phase } from './composition.js';
import { CompositionObjectStore } from './importer.js';

const BIZ_ID = 'ime-composition-validation';
const ime = new CompositionController();
const objectStore = new CompositionObjectStore();

const state = {
  sample: null,
  rules: [],
  values: {},
  errors: {},
};

const $ = (id) => document.getElementById(id);

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

async function loadVersions() {
  const data = await fetchJSON(`/api/versions?bizId=${encodeURIComponent(BIZ_ID)}`);
  const select = $('version-select');
  select.innerHTML = '';
  for (const version of data.versions) {
    const opt = document.createElement('option');
    opt.value = version;
    opt.textContent = version;
    select.appendChild(opt);
  }
  select.value = data.versions[data.versions.length - 1];
}

async function loadSample(version) {
  const qs = new URLSearchParams({ bizId: BIZ_ID });
  if (version) qs.set('version', version);
  state.sample = await fetchJSON(`/api/sample?${qs.toString()}`);
  state.rules = state.sample.fields;
  state.values = Object.fromEntries(state.rules.map((r) => [r.fieldId, ime.getDraft(r.fieldId)]));
  state.errors = {};
  $('lang-select').value = state.sample.ruleLang;
  renderFields();
  renderErrors();
}

function renderFields() {
  const container = $('fields');
  container.innerHTML = '';
  for (const rule of state.rules) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.dataset.fieldId = rule.fieldId;

    const label = document.createElement('label');
    label.textContent = `${rule.label}（${rule.fieldId}）`;
    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.fieldId = rule.fieldId;
    input.value = state.values[rule.fieldId] || '';
    input.autocomplete = 'off';

    const meta = document.createElement('div');
    meta.className = 'rule';
    meta.textContent = `${rule.required ? '必填' : '可选'} · ${rule.minRunes}-${rule.maxRunes} 字符`;

    const errorBox = document.createElement('div');
    errorBox.className = 'error';
    errorBox.dataset.errorFor = rule.fieldId;

    wrap.append(label, input, meta, errorBox);
    container.appendChild(wrap);
    bindInput(input);
  }
}

function renderErrors() {
  for (const rule of state.rules) {
    const box = document.querySelector(`[data-error-for="${rule.fieldId}"]`);
    const input = document.querySelector(`input[data-field-id="${rule.fieldId}"]`);
    const err = state.errors[rule.fieldId];
    if (!err) {
      box.textContent = '';
      input.removeAttribute('aria-invalid');
      continue;
    }
    box.innerHTML =
      `<span class="error-marker">字符 ${err.index + 1}</span>：${err.message}（${err.code}）`;
    input.setAttribute('aria-invalid', 'true');
    // 码点偏移映射回 DOM 的 UTF-16 选区，定位到正确字段与字符。
    const pos = mapToSelection(input.value, err.index);
    input.focus();
    input.setSelectionRange(pos, pos + (err.length ? 1 : 0));
  }
}

function runValidation() {
  // 组合中绝不校验，避免半截拼音/假名被当成非法字符串。
  if (ime.isComposing()) return;
  state.errors = validateForm(state.values, state.rules);
  renderErrors();
}

function bindInput(input) {
  const fieldId = input.dataset.fieldId;

  input.addEventListener('focus', () => ime.focusField(fieldId));

  input.addEventListener('compositionstart', () => {
    ime.startComposition(fieldId, input.value);
    input.classList.add('composing');
  });

  input.addEventListener('compositionupdate', (event) => {
    ime.updateComposition(event.data);
  });

  // 浏览器对候选切换没有统一事件，用方向键/回车记录 candidate 状态。
  input.addEventListener('keydown', (event) => {
    if (!ime.isComposing()) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      ime.switchCandidate(event.key === 'ArrowDown' ? 'next' : 'prev');
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      ime.confirmCandidate('current');
    }
  });

  input.addEventListener('compositionend', (event) => {
    input.classList.remove('composing');
    const committed = ime.commit(event.target.value);
    if (committed) {
      state.values[committed.fieldId] = committed.value;
      input.value = committed.value;
    }
    runValidation();
  });

  // 组合未提交时 input 事件属于半截输入，不写入正式值、不校验。
  input.addEventListener('input', (event) => {
    if (event.isComposing || ime.isComposing()) return;
    state.values[fieldId] = input.value;
    runValidation();
  });

  input.addEventListener('blur', () => {
    if (ime.isComposing()) ime.endComposition('blur');
  });

  // 粘贴/撤销后在下一个任务帧按新值与选区重新校验，位置映射到正确字符。
  input.addEventListener('beforeinput', (event) => {
    if (event.inputType === 'insertFromPaste' || event.inputType === 'historyUndo') {
      input.dataset.pendingOp = event.inputType;
      setTimeout(() => {
        if (!ime.isComposing()) {
          state.values[fieldId] = input.value;
          runValidation();
          delete input.dataset.pendingOp;
        }
      }, 0);
    }
  });
}

function renderBanner(snap) {
  const banner = $('phase-banner');
  banner.className = `banner ${snap.phase}`;
  $('phase-text').textContent = snap.phase;
  $('phase-field').textContent = snap.activeField ? `字段=${snap.activeField}` : '';
  $('phase-draft').textContent = snap.draft ? `草稿=${snap.draft}` : '';
  const hint = $('submit-hint');
  $('submit-btn').disabled = !snap.canSubmit;
  hint.textContent = snap.canSubmit ? '' : '组合进行中，半截输入不能提交';
  hint.className = snap.canSubmit ? 'hint' : 'hint blocked';
}

function renderHistory() {
  const list = $('history-list');
  list.innerHTML = '';
  for (const event of ime.history()) {
    const li = document.createElement('li');
    li.className = `t-${event.type}`;
    li.textContent = `#${event.seq} [${event.type}] ${event.fieldId || '-'} ${JSON.stringify(
      Object.fromEntries(Object.entries(event).filter(([k]) =>
        ['action', 'candidate', 'draft', 'text', 'reason', 'ruleLang'].includes(k))),
    )}`;
    list.appendChild(li);
  }
}

function renderObjects(result) {
  $('object-list').innerHTML = objectStore
    .list()
    .map((o) => `<li>${o.id}（${o.name}）</li>`)
    .join('');
  if (result) {
    $('import-result').textContent =
      `导入 ${result.total}：新增 ${result.added.length}，去重跳过 ${result.skipped.length}，现存 ${result.stored}`;
  }
}

function bindToolbar() {
  $('version-select').addEventListener('change', (e) => loadSample(e.target.value));
  $('lang-select').addEventListener('change', (e) => {
    const result = ime.switchLanguage(e.target.value);
    if (result.ended) {
      state.values[result.retainedField] = ime.getDraft(result.retainedField);
    }
    runValidation();
  });

  $('reopen-btn').addEventListener('click', () => {
    ime.closeSession();
    ime.reopenSession();
  });

  $('ime-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!ime.canSubmit()) {
      $('submit-hint').textContent = '存在未提交的输入法组合，已拦截提交';
      $('submit-hint').className = 'hint blocked';
      return;
    }
    runValidation();
    const ok = Object.keys(state.errors).length === 0;
    const hint = $('submit-hint');
    hint.textContent = ok ? '校验通过，已提交（联调模拟）' : '校验未通过，请定位标红字段';
    hint.className = ok ? 'hint ok' : 'hint blocked';
  });

  const sampleA = { id: 'obj-a', name: '组合对象 A' };
  const sampleB = { id: 'obj-b', name: '组合对象 B' };
  $('import-a').addEventListener('click', () =>
    renderObjects(objectStore.importAll([sampleA, sampleB])));
  $('import-dup').addEventListener('click', () =>
    renderObjects(objectStore.importAll([sampleA])));
  $('remove-a').addEventListener('click', () => {
    objectStore.remove(sampleA);
    renderObjects();
    $('import-result').textContent = '已删除 obj-a，可再次导入';
  });
}

async function init() {
  ime.onChange((snap) => {
    renderBanner(snap);
    renderHistory();
  });
  bindToolbar();
  await loadVersions();
  await loadSample($('version-select').value);
  renderBanner(ime.snapshot());
}

init().catch((err) => {
  $('submit-hint').textContent = `初始化失败：${err.message}`;
});

export { ime, objectStore, state, BIZ_ID, loadVersions, loadSample, runValidation, $, fetchJSON };
