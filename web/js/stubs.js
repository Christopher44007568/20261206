/*
 * stubs.js — 四类前端资源的本地桩负载。
 * 所有负载都是内存中的字符串（CSS / JS / SVG / 字体声明），
 * 由 hub.js 的 LocalResourceHub 模拟加载成败；任何一步都不发起网络请求。
 */
(function (global) {
  'use strict';

  var STYLE_PRIMARY = `
#pvPage {
  --pv-bg: #f4f7ff; --pv-card: #ffffff; --pv-ink: #18233f;
  --pv-soft: #5b6785; --pv-line: #dde5f6; --pv-accent: #2f54eb; --pv-accent-2: #13c2c2;
  --pv-font-display: "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", serif;
  --pv-font-body: -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  background: linear-gradient(180deg, #eef3ff 0%, #f7f9ff 40%, #ffffff 100%);
  color: var(--pv-ink); font-family: var(--pv-font-body); padding: 0 0 22px;
}
#pvPage[data-pv-theme="warm"] { --pv-accent: #d46b08; --pv-accent-2: #eb2f96; background: linear-gradient(180deg,#fff4e6 0%,#fffaf3 45%,#fff 100%); }
.pv-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 22px; border-bottom: 1px solid var(--pv-line); background: rgba(255,255,255,.82); backdrop-filter: blur(4px); position: sticky; top: 0; z-index: 2; flex-wrap: wrap; }
.pv-brand { font-family: var(--pv-font-display); font-size: 19px; font-weight: 800; color: var(--pv-accent); letter-spacing: 1px; }
.pv-brand-sub { font-size: 12px; color: var(--pv-soft); font-family: var(--pv-font-body); font-weight: 400; }
.pv-nav { display: flex; gap: 8px; flex-wrap: wrap; }
.pv-entry { border: 1px solid var(--pv-line); background: #fff; color: var(--pv-ink); border-radius: 999px; padding: 6px 14px; font-size: 13px; cursor: pointer; transition: all .15s; }
button.pv-entry:hover:not(:disabled) { border-color: var(--pv-accent); color: var(--pv-accent); }
.pv-entry-text { cursor: default; display: inline-flex; align-items: center; gap: 5px; }
.pv-hero { display: grid; grid-template-columns: 1.15fr .85fr; gap: 22px; padding: 26px 22px 18px; align-items: center; }
.pv-kicker { font-family: var(--mono, monospace); font-size: 11px; letter-spacing: 3px; color: var(--pv-accent-2); margin: 0 0 8px; font-weight: 700; }
.pv-title { font-family: var(--pv-font-display); font-size: 34px; line-height: 1.25; margin: 0 0 10px; font-weight: 900; }
.pv-desc { color: var(--pv-soft); font-size: 14px; margin: 0 0 16px; max-width: 46em; }
.pv-hero-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.pv-btn { border-radius: 10px; padding: 10px 18px; font-size: 14px; font-weight: 700; cursor: pointer; border: 1px solid transparent; }
.pv-btn-primary { background: linear-gradient(120deg, var(--pv-accent), #6b8bff); color: #fff; box-shadow: 0 8px 18px rgba(47,84,235,.28); }
.pv-btn-primary:hover:not(:disabled) { transform: translateY(-1px); }
.pv-btn-ghost { background: #fff; border-color: var(--pv-line); color: var(--pv-accent); }
.pv-run-result { margin: 12px 0 0; font-size: 12.5px; color: var(--pv-soft); background: var(--pv-card); border: 1px dashed var(--pv-line); border-radius: 8px; padding: 7px 11px; min-height: 20px; }
.pv-hero-media { border-radius: 16px; overflow: hidden; box-shadow: 0 16px 36px rgba(24,35,63,.18); border: 1px solid var(--pv-line); background: #fff; }
.pv-hero-media svg { display: block; width: 100%; height: auto; }
.pv-block { padding: 14px 22px; }
.pv-section-title { font-size: 16px; margin: 0 0 12px; display: flex; align-items: center; gap: 8px; }
.pv-composite-tag { font-size: 10.5px; font-weight: 700; color: var(--pv-accent); background: #e8efff; border-radius: 999px; padding: 2px 9px; }
.pv-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.pv-grid-cell { background: var(--pv-card); border: 1px solid var(--pv-line); border-radius: 12px; padding: 18px 12px; text-align: center; font-weight: 700; color: var(--pv-soft); box-shadow: 0 4px 12px rgba(24,35,63,.05); }
.pv-gallery { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }
.pv-gallery .pv-thumb { border-radius: 12px; overflow: hidden; border: 1px solid var(--pv-line); background: #fff; }
.pv-gallery .pv-thumb svg { display: block; width: 100%; height: 92px; }
.pv-feed-block .pv-live-dot { width: 9px; height: 9px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 0 4px rgba(34,197,94,.18); animation: pv-pulse 1.4s infinite; }
@keyframes pv-pulse { 50% { opacity: .45; } }
.pv-feed { display: flex; flex-direction: column; gap: 6px; min-height: 64px; }
.pv-feed-row { background: var(--pv-card); border: 1px solid var(--pv-line); border-left: 4px solid var(--pv-accent-2); border-radius: 8px; padding: 7px 12px; font-size: 12.5px; }
.pv-dashboard-body, .pv-showcase-body, .pv-interactive-gallery { background: var(--pv-card); border: 1px solid var(--pv-line); border-radius: 12px; padding: 14px; font-size: 13px; color: var(--pv-soft); }
.pv-dash-cards { display: grid; grid-template-columns: repeat(3,1fr); gap: 10px; }
.pv-dash-card { border-radius: 10px; padding: 12px; color: #fff; font-weight: 700; }
.pv-dash-card:nth-child(1){ background: linear-gradient(135deg,#2f54eb,#5b8cff); }
.pv-dash-card:nth-child(2){ background: linear-gradient(135deg,#0e7490,#22d3ee); }
.pv-dash-card:nth-child(3){ background: linear-gradient(135deg,#7c3aed,#a78bfa); }
.pv-showcase-body { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: center; }
.pv-showcase-body svg { width: 100%; height: auto; border-radius: 10px; }
.pv-ig-grid { display: grid; grid-template-columns: repeat(4,1fr); gap: 8px; }
.pv-ig-item { border-radius: 10px; overflow: hidden; border: 1px solid var(--pv-line); position: relative; cursor: pointer; }
.pv-ig-item svg { display:block; width:100%; height: 70px; }
.pv-ig-item.active { outline: 3px solid var(--pv-accent); }
.pv-footer { padding: 16px 22px 4px; font-size: 11.5px; color: #94a0bd; text-align: center; }
@media (max-width: 860px) { .pv-hero { grid-template-columns: 1fr; } .pv-grid, .pv-gallery { grid-template-columns: repeat(2,1fr); } .pv-dash-cards, .pv-showcase-body, .pv-ig-grid { grid-template-columns: repeat(2,1fr); } .pv-title { font-size: 26px; } }
`;

  var STYLE_ALT = `
#pvPage {
  --pv-bg: #fdf6ec; --pv-card: #fffdf8; --pv-ink: #3d2b1f; --pv-soft: #8a6f55; --pv-line: #f0e0c8;
  --pv-accent: #c2410c; --pv-accent-2: #0f766e;
  --pv-font-display: "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  --pv-font-body: "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  background: repeating-linear-gradient(45deg, #fff8ee 0 18px, #fdf1e0 18px 36px);
  color: var(--pv-ink); font-family: var(--pv-font-body); padding: 0 0 22px;
}
.pv-header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:14px 22px; border-bottom:3px double var(--pv-line); background:#fffaf2; flex-wrap:wrap; }
.pv-brand { font-family: var(--pv-font-display); font-size: 20px; font-weight: 900; color: var(--pv-accent); letter-spacing: 4px; }
.pv-brand-sub { font-size:12px; color: var(--pv-soft); }
.pv-nav { display:flex; gap:8px; flex-wrap:wrap; }
.pv-entry { border: 2px solid var(--pv-accent); background: #fff; color: var(--pv-accent); border-radius: 4px; padding: 6px 14px; font-size: 13px; font-weight: 700; cursor:pointer; }
button.pv-entry:hover:not(:disabled) { background: var(--pv-accent); color: #fff; }
.pv-entry-text { cursor:default; }
.pv-hero { display:grid; grid-template-columns: 1fr 1fr; gap:22px; padding:26px 22px 18px; align-items:center; }
.pv-kicker { font-size:11px; letter-spacing:4px; color: var(--pv-accent-2); margin:0 0 8px; font-weight:800; }
.pv-title { font-family: var(--pv-font-display); font-size: 32px; line-height:1.3; margin:0 0 10px; font-weight:900; text-transform: none; }
.pv-desc { color: var(--pv-soft); font-size:14px; margin:0 0 16px; }
.pv-hero-actions { display:flex; gap:10px; flex-wrap:wrap; }
.pv-btn { border-radius: 4px; padding:10px 18px; font-size:14px; font-weight:800; cursor:pointer; border:2px solid var(--pv-accent); }
.pv-btn-primary { background: var(--pv-accent); color:#fff; }
.pv-btn-primary:hover:not(:disabled) { background:#9a3412; }
.pv-btn-ghost { background:#fff; color: var(--pv-accent); }
.pv-run-result { margin:12px 0 0; font-size:12.5px; color: var(--pv-soft); background: var(--pv-card); border:2px dashed var(--pv-line); border-radius:4px; padding:7px 11px; }
.pv-hero-media { border: 3px solid var(--pv-ink); border-radius: 4px; overflow:hidden; box-shadow: 8px 8px 0 #e7c9a3; background:#fff; }
.pv-hero-media svg { display:block; width:100%; height:auto; }
.pv-block { padding:14px 22px; }
.pv-section-title { font-size:16px; margin:0 0 12px; display:flex; align-items:center; gap:8px; }
.pv-composite-tag { font-size:10.5px; font-weight:800; color:#fff; background: var(--pv-accent-2); border-radius:4px; padding:2px 9px; }
.pv-grid { display:grid; grid-template-columns: repeat(2,1fr); gap:10px; }
.pv-grid-cell { background: var(--pv-card); border:2px solid var(--pv-line); border-radius:4px; padding:20px 12px; text-align:center; font-weight:800; color: var(--pv-soft); }
.pv-gallery { display:grid; grid-template-columns: repeat(3,1fr); gap:10px; margin-top:12px; }
.pv-gallery .pv-thumb { border:2px solid var(--pv-line); border-radius:4px; overflow:hidden; background:#fff; }
.pv-gallery .pv-thumb svg { display:block; width:100%; height:92px; }
.pv-feed { display:flex; flex-direction:column; gap:6px; min-height:64px; }
.pv-feed-row { background: var(--pv-card); border:2px solid var(--pv-line); border-left:6px solid var(--pv-accent); border-radius:4px; padding:7px 12px; font-size:12.5px; }
.pv-dashboard-body, .pv-showcase-body, .pv-interactive-gallery { background: var(--pv-card); border:2px solid var(--pv-line); border-radius:4px; padding:14px; font-size:13px; color: var(--pv-soft); }
.pv-dash-cards { display:grid; grid-template-columns: repeat(3,1fr); gap:10px; }
.pv-dash-card { border-radius:4px; padding:12px; color:#fff; font-weight:800; }
.pv-dash-card:nth-child(1){ background:#c2410c; } .pv-dash-card:nth-child(2){ background:#0f766e; } .pv-dash-card:nth-child(3){ background:#a16207; }
.pv-showcase-body { display:grid; grid-template-columns:1fr 1fr; gap:12px; align-items:center; }
.pv-showcase-body svg { width:100%; height:auto; border-radius:4px; }
.pv-ig-grid { display:grid; grid-template-columns: repeat(4,1fr); gap:8px; }
.pv-ig-item { border:2px solid var(--pv-line); border-radius:4px; overflow:hidden; cursor:pointer; }
.pv-ig-item svg { display:block; width:100%; height:70px; }
.pv-ig-item.active { outline: 3px solid var(--pv-accent); }
.pv-footer { padding:16px 22px 4px; font-size:11.5px; color:#b09472; text-align:center; }
`;

  var STYLE_PLACEHOLDER = `
#pvPage { background: #f3f4f6; color: #1f2937; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; padding: 0 0 20px; }
.pv-header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 20px; background:#e5e7eb; border-bottom:1px solid #d1d5db; flex-wrap:wrap; }
.pv-brand { font-size:17px; font-weight:700; }
.pv-brand-sub { font-size:12px; color:#6b7280; }
.pv-nav { display:flex; gap:8px; flex-wrap:wrap; }
.pv-entry { border:1px solid #9ca3af; background:#f9fafb; color:#374151; border-radius:6px; padding:6px 12px; font-size:13px; }
.pv-entry-text { cursor:default; }
.pv-hero { display:grid; grid-template-columns: 1.1fr .9fr; gap:18px; padding:22px 20px 14px; align-items:center; }
.pv-kicker { font-size:11px; letter-spacing:2px; color:#6b7280; margin:0 0 6px; font-weight:700; }
.pv-title { font-size:26px; line-height:1.3; margin:0 0 8px; font-weight:800; }
.pv-desc { color:#4b5563; font-size:13.5px; margin:0 0 14px; }
.pv-hero-actions { display:flex; gap:10px; flex-wrap:wrap; }
.pv-btn { border-radius:6px; padding:9px 16px; font-size:13.5px; font-weight:600; border:1px solid #9ca3af; background:#e5e7eb; color:#374151; }
.pv-btn-primary { background:#9ca3af; border-color:#6b7280; color:#fff; }
.pv-run-result { margin:10px 0 0; font-size:12px; color:#6b7280; background:#f9fafb; border:1px dashed #9ca3af; border-radius:6px; padding:7px 10px; }
.pv-hero-media { border:1px solid #d1d5db; border-radius:8px; overflow:hidden; background:#e5e7eb; min-height:180px; display:grid; place-items:center; }
.pv-block { padding:12px 20px; }
.pv-section-title { font-size:15px; margin:0 0 10px; }
.pv-composite-tag { font-size:10.5px; background:#d1d5db; color:#374151; border-radius:999px; padding:2px 9px; margin-left:8px; }
.pv-grid { display:grid; grid-template-columns: repeat(3,1fr); gap:8px; }
.pv-grid-cell { background:#e5e7eb; border:1px dashed #9ca3af; border-radius:8px; padding:20px 10px; text-align:center; font-size:12.5px; color:#6b7280; }
.pv-gallery { display:grid; grid-template-columns: repeat(3,1fr); gap:8px; margin-top:10px; }
.pv-thumb { background:#e5e7eb; border:1px dashed #9ca3af; border-radius:8px; height:92px; display:grid; place-items:center; color:#6b7280; font-size:12px; }
.pv-feed { display:flex; flex-direction:column; gap:6px; min-height:56px; }
.pv-feed-row { background:#f9fafb; border:1px solid #d1d5db; border-radius:6px; padding:7px 12px; font-size:12.5px; color:#4b5563; }
.pv-dashboard-body, .pv-showcase-body, .pv-interactive-gallery { background:#f9fafb; border:1px dashed #9ca3af; border-radius:8px; padding:14px; font-size:12.5px; color:#6b7280; }
.pv-dash-cards { display:grid; grid-template-columns: repeat(3,1fr); gap:8px; }
.pv-dash-card { background:#e5e7eb; border:1px dashed #9ca3af; border-radius:8px; padding:14px 10px; text-align:center; color:#4b5563; font-weight:700; font-size:12.5px; }
.pv-showcase-body { display:grid; grid-template-columns:1fr 1fr; gap:10px; align-items:center; }
.pv-showcase-placeholder { background:#e5e7eb; border:1px dashed #9ca3af; border-radius:8px; min-height:110px; display:grid; place-items:center; color:#6b7280; font-size:12.5px; text-align:center; padding:8px; }
.pv-ig-grid { display:grid; grid-template-columns: repeat(4,1fr); gap:8px; }
.pv-ig-item { background:#e5e7eb; border:1px dashed #9ca3af; border-radius:8px; height:70px; display:grid; place-items:center; color:#6b7280; font-size:11px; text-align:center; }
.pv-footer { padding:14px 20px 4px; font-size:11px; color:#9ca3af; text-align:center; }
@media (max-width: 860px) { .pv-hero, .pv-showcase-body { grid-template-columns:1fr; } .pv-grid, .pv-gallery, .pv-dash-cards, .pv-ig-grid { grid-template-columns: repeat(2,1fr); } }
`;

  var FONT_PRIMARY = `
#pvPage { --pv-font-display: "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", "SimSun", serif; --pv-font-icon: "DejaVu Sans Mono", "Noto Sans Mono CJK SC", monospace; }
#pv-feat-display-title { letter-spacing: 1.5px; }
.pv-entry-text[data-feature="feat-icon-badges"]::before { content: "◆ ● ▲"; font-family: var(--pv-font-icon); color: var(--pv-accent-2, #13c2c2); margin-right: 6px; letter-spacing: 2px; }
`;

  var FONT_ALT = `
#pvPage { --pv-font-display: "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif; --pv-font-icon: "Noto Sans CJK SC", "PingFang SC", sans-serif; }
#pv-feat-display-title { letter-spacing: 0.5px; font-weight: 900; }
.pv-entry-text[data-feature="feat-icon-badges"]::before { content: "✦ ✚ ★"; font-family: var(--pv-font-icon); color: var(--pv-accent, #2f54eb); margin-right: 6px; letter-spacing: 2px; }
`;

  var FONT_PLACEHOLDER = `
#pvPage { --pv-font-display: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; --pv-font-icon: system-ui, sans-serif; }
#pv-feat-display-title { letter-spacing: 0; }
.pv-entry-text[data-feature="feat-icon-badges"]::before { content: "[图标占位]"; font-family: var(--pv-font-icon); color: #6b7280; margin-right: 6px; font-size: 11px; }
`;

  function svgHero(theme) {
    if (theme === 'alt') {
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 300" role="img" aria-label="替代主视觉桩">
  <defs><linearGradient id="ha" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f59e0b"/><stop offset="1" stop-color="#db2777"/></linearGradient></defs>
  <rect width="480" height="300" fill="#fff7ed"/>
  <circle cx="390" cy="70" r="52" fill="url(#ha)" opacity="0.9"/>
  <rect x="48" y="60" width="210" height="18" rx="9" fill="#9a3412"/>
  <rect x="48" y="96" width="300" height="12" rx="6" fill="#d6a06a"/>
  <rect x="48" y="120" width="260" height="12" rx="6" fill="#e7c9a3"/>
  <rect x="48" y="170" width="120" height="46" rx="10" fill="#c2410c"/>
  <text x="108" y="199" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="700" fill="#fff">替代视觉</text>
  <rect x="180" y="170" width="120" height="46" rx="10" fill="#fff" stroke="#c2410c" stroke-width="2"/>
  <text x="240" y="199" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="700" fill="#c2410c">ALT</text>
  <text x="48" y="262" font-family="monospace" font-size="12" fill="#8a6f55">local://stub/image/portal-hero-alt.svg</text>
</svg>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 300" role="img" aria-label="主视觉图片桩">
  <defs><linearGradient id="hp" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2f54eb"/><stop offset="1" stop-color="#13c2c2"/></linearGradient></defs>
  <rect width="480" height="300" fill="#eef3ff"/>
  <path d="M0 230 L120 150 L230 210 L360 120 L480 190 L480 300 L0 300 Z" fill="url(#hp)" opacity="0.85"/>
  <circle cx="110" cy="80" r="34" fill="#ffe08a"/>
  <rect x="48" y="58" width="180" height="18" rx="9" fill="#1d39c4"/>
  <rect x="48" y="92" width="280" height="12" rx="6" fill="#8ea2e8"/>
  <rect x="48" y="114" width="230" height="12" rx="6" fill="#b9c7f5"/>
  <rect x="48" y="160" width="132" height="44" rx="10" fill="#2f54eb"/>
  <text x="114" y="188" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#fff">主视觉</text>
  <text x="48" y="278" font-family="monospace" font-size="12" fill="#5b6785">local://stub/image/portal-hero.svg</text>
</svg>`;
  }

  function svgPlaceholder(label) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 300" role="img" aria-label="静态图片占位">
  <rect width="480" height="300" fill="#e5e7eb"/>
  <rect x="24" y="24" width="432" height="252" rx="14" fill="#f3f4f6" stroke="#9ca3af" stroke-width="2" stroke-dasharray="10 8"/>
  <circle cx="240" cy="128" r="34" fill="none" stroke="#9ca3af" stroke-width="6"/>
  <path d="M200 196 L232 164 L252 184 L272 160 L292 196 Z" fill="#9ca3af"/>
  <text x="240" y="238" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="#6b7280">${label || '静态图片占位'}</text>
</svg>`;
  }

  function svgThumb(seed, theme) {
    const palettes = theme === 'alt'
      ? [['#c2410c', '#fbbf24'], ['#0f766e', '#5eead4'], ['#a16207', '#fde68a']]
      : [['#2f54eb', '#7dd3fc'], ['#7c3aed', '#c4b5fd'], ['#0e7490', '#67e8f9']];
    const p = palettes[seed % palettes.length];
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 92" role="img" aria-label="图集桩 ${seed + 1}">
  <rect width="160" height="92" fill="${p[1]}"/>
  <rect x="0" y="60" width="160" height="32" fill="${p[0]}" opacity="0.85"/>
  <circle cx="${30 + seed * 38}" cy="30" r="14" fill="${p[0]}" opacity="0.9"/>
  <text x="80" y="82" text-anchor="middle" font-family="monospace" font-size="11" fill="#fff">STUB-${seed + 1}</text>
</svg>`;
  }

  // 脚本桩：以字符串形式在本地执行，真正绑定预览页“一键运行”并驱动实时面板。
  // 每次执行都通过 window.__RFO_PREVIEW__ 登记定时器，便于降级/恢复时回收。
  var SCRIPT_PRIMARY = [
    '(function (RFO) {',
    '  var ticks = 0;',
    '  function setResult(t) { var el = document.getElementById("pvRunResult"); if (el) el.textContent = t; }',
    '  function wire() {',
    '    document.querySelectorAll(\'[data-feature="feat-quick-run"]\').forEach(function (btn) {',
    '      if (btn.dataset.rfoWired === "primary") return;',
    '      btn.dataset.rfoWired = "primary";',
    '      btn.addEventListener("click", function () {',
    '        ticks += 1;',
    '        setResult("一键运行完成（主脚本桩 portal-core.js 本地执行）：第 " + ticks + " 次编排，闭环在本地完成。");',
    '      });',
    '    });',
    '  }',
    '  function feed() {',
    '    var box = document.getElementById("pvFeed");',
    '    if (!box || RFO.feedTimer) return;',
    '    var n = 0; box.innerHTML = "";',
    '    RFO.feedTimer = setInterval(function () {',
    '      n += 1;',
    '      var row = document.createElement("div");',
    '      row.className = "pv-feed-row";',
    '      row.textContent = "动态 #" + n + " · 主脚本桩推送 · " + new Date().toLocaleTimeString();',
    '      box.appendChild(row);',
    '      while (box.children.length > 5) box.removeChild(box.firstChild);',
    '    }, 900);',
    '  }',
    '  wire(); feed();',
    '})(window.__RFO_PREVIEW__ || (window.__RFO_PREVIEW__ = {}));'
  ].join("\n");

  var SCRIPT_ALT = [
    '(function (RFO) {',
    '  var ticks = 0;',
    '  function setResult(t) { var el = document.getElementById("pvRunResult"); if (el) el.textContent = t; }',
    '  function wire() {',
    '    document.querySelectorAll(\'[data-feature="feat-quick-run"]\').forEach(function (btn) {',
    '      if (btn.dataset.rfoWired === "alt") return;',
    '      btn.dataset.rfoWired = "alt";',
    '      btn.addEventListener("click", function () {',
    '        ticks += 1;',
    '        setResult("一键运行完成（替代脚本桩 portal-core.lite.js 本地执行）：第 " + ticks + " 次，轻量能力集合不变。");',
    '      });',
    '    });',
    '  }',
    '  function feed() {',
    '    var box = document.getElementById("pvFeed");',
    '    if (!box || RFO.feedTimer) return;',
    '    var n = 0; box.innerHTML = "";',
    '    RFO.feedTimer = setInterval(function () {',
    '      n += 1;',
    '      var row = document.createElement("div");',
    '      row.className = "pv-feed-row";',
    '      row.textContent = "动态 #" + n + " · 替代脚本桩(lite)推送 · " + new Date().toLocaleTimeString();',
    '      box.appendChild(row);',
    '      while (box.children.length > 5) box.removeChild(box.firstChild);',
    '    }, 700);',
    '  }',
    '  wire(); feed();',
    '})(window.__RFO_PREVIEW__ || (window.__RFO_PREVIEW__ = {}));'
  ].join("\n");

  global.RFO_STUBS = {
    STYLE_PRIMARY: STYLE_PRIMARY, STYLE_ALT: STYLE_ALT, STYLE_PLACEHOLDER: STYLE_PLACEHOLDER,
    FONT_PRIMARY: FONT_PRIMARY, FONT_ALT: FONT_ALT, FONT_PLACEHOLDER: FONT_PLACEHOLDER,
    SCRIPT_PRIMARY: SCRIPT_PRIMARY, SCRIPT_ALT: SCRIPT_ALT,
    svgHero: svgHero, svgPlaceholder: svgPlaceholder, svgThumb: svgThumb
  };
})(window);
