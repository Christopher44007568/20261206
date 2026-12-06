import { TimelineController } from './timeline.js';

const $ = (sel) => document.querySelector(sel);

const enterKeyframes = [
  { opacity: 0, transform: 'translateY(24px) scale(0.92)' },
  { opacity: 1, transform: 'translateY(0) scale(1)' },
];
const exitKeyframes = [
  { opacity: 1, transform: 'translateY(0) scale(1)' },
  { opacity: 0, transform: 'translateY(-24px) scale(0.92)' },
];

// Staggered enter/exit windows on one shared 6s timeline.
const plans = {
  'card-a': { enter: { start: 200, duration: 600 }, exit: { start: 3600, duration: 600 } },
  'card-b': { enter: { start: 700, duration: 600 }, exit: { start: 4100, duration: 600 } },
  'card-c': { enter: { start: 1200, duration: 600 }, exit: { start: 4600, duration: 600 } },
};

async function postBusinessEvent(entry) {
  try {
    await fetch('/api/timeline/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    });
  } catch {
    // Local integration service may be offline; business log stays in page.
  }
}

const controller = new TimelineController({
  onBusinessEvent: (entry) => {
    postBusinessEvent(entry);
    renderBusinessLog();
  },
  onChange: render,
});

for (const [id, plan] of Object.entries(plans)) {
  controller.registerElement(id, document.getElementById(id), {
    enter: { ...plan.enter, keyframes: enterKeyframes },
    exit: { ...plan.exit, keyframes: exitKeyframes },
  });
}

$('#btn-play').addEventListener('click', () => { controller.play(); render(); });
$('#btn-pause').addEventListener('click', () => { controller.pause(); render(); });
$('#btn-cancel').addEventListener('click', () => { controller.cancel(); render(); });
$('#seek').addEventListener('input', (e) => {
  controller.seek(Number(e.target.value));
  render();
});
$('#rate').addEventListener('change', (e) => {
  controller.setRate(Number(e.target.value));
  render();
});
$('#btn-reduced').addEventListener('click', () => {
  controller.enterReducedMotion();
  render();
});

$('#btn-inspect').addEventListener('click', () => {
  const v = Number($('#restore-version').value);
  const mods = controller.modificationsAfter(v);
  alert(mods.length === 0
    ? `版本 ${v} 之后没有新增修改。`
    : `版本 ${v} 之后的新增修改：\n` +
      mods.map((m) => `v${m.version} ${m.type}`).join('\n'));
});

$('#btn-restore').addEventListener('click', () => {
  const v = Number($('#restore-version').value);
  const result = controller.restoreVersion(v);
  if (!result.restored) {
    const names = result.laterModifications
      .map((m) => `v${m.version} ${m.type}`).join('\n');
    if (confirm(`恢复旧版 v${v} 前需识别之后新增修改：\n${names}\n\n确认恢复？`)) {
      controller.restoreVersion(v, { acknowledge: true });
    }
  }
  render();
});

function render() {
  const info = {
    版本: controller.version,
    动画定位: `${controller.animationTime.toFixed(0)} ms`,
    业务时间: `${controller.businessTime.toFixed(0)} ms`,
    倍速: `${controller.rate}x`,
    播放中: controller.playing ? '是' : '否',
    稳定: controller.stable ? '是' : '否',
    减少动效: controller.reducedMotion ? '是' : '否',
  };
  $('#status').innerHTML = Object.entries(info)
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  if (!controller.playing) $('#seek').value = String(controller.animationTime);

  const select = $('#restore-version');
  const current = select.value;
  select.innerHTML = controller.snapshots.keys()
    .map((v) => `<option value="${v}">v${v}</option>`).join('');
  if (current) select.value = current;

  $('#history-log').innerHTML = controller.history
    .map((h) => `<li>v${h.version} ${h.type} @业务时间 ${h.businessTime.toFixed(0)}ms</li>`)
    .join('');
}

function renderBusinessLog() {
  $('#business-log').innerHTML = controller.businessLog
    .map((e) => `<li>${e.elementId} → ${e.businessState} ` +
      `@业务时间 ${e.businessTime.toFixed(0)}ms (v${e.version})</li>`)
    .join('');
}

render();
