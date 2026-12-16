/**
 * 共享样式：报告页与站点页用同一份 CSS，避免"CLI 一套语言、网页另一套语言"。
 *
 * 约束：单文件、零外部资源（不引 CDN、不引字体、不引图标库），
 * 所以样式全部写在这里，用类名约定取用。
 */

export const PALETTE = {
  'real-short': '#dc2626',
  'real-clearance': '#ea580c',
  'hole-spacing': '#a21caf',
  'board-edge': '#db2777',
  'same-net-contact': '#9ca3af',
  'engine-noise': '#6b7280',
  unexplained: '#eab308',
  'spacing-review': '#b45309',
  connectivity: '#2563eb',
  'netlist-mismatch': '#7c3aed',
  'constraint-review': '#854d0e',
  ok: '#16a34a',
  bad: '#dc2626',
};

export const CSS = `
:root { color-scheme: light; --ink:#111827; --muted:#6b7280; --line:#e5e7eb; --bg:#f9fafb; --card:#ffffff; }
* { box-sizing: border-box; }
body { margin:0; font:14px/1.65 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif; color:var(--ink); background:var(--bg); }
a { color:#1d4ed8; text-decoration:none; }
a:hover { text-decoration:underline; }
header.top { padding:26px 32px 10px; }
header.top h1 { font-size:21px; margin:0 0 6px; letter-spacing:.2px; }
header.top .sub { color:var(--muted); font-size:13px; }
main { padding:6px 32px 40px; max-width:1180px; }
section { margin:22px 0 0; }
h2 { font-size:15px; margin:0 0 10px; font-weight:600; }
h2 .hint { font-weight:400; color:var(--muted); font-size:12.5px; margin-left:8px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px 18px; }
.grid { display:grid; gap:14px; }
.grid.cards { grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); }
.grid.kpi { grid-template-columns:repeat(auto-fill,minmax(150px,1fr)); }
.kpi .card { padding:12px 14px; }
.kpi .n { font-size:24px; font-weight:650; line-height:1.2; }
.kpi .l { color:var(--muted); font-size:12.5px; }
.kpi .n small { font-size:12px; color:var(--muted); font-weight:500; margin-left:3px; }
.pill { display:inline-flex; align-items:center; gap:6px; font-size:12px; padding:2px 9px; border-radius:999px; border:1px solid var(--line); background:#fff; color:var(--muted); }
.pill.ok { color:#166534; border-color:#bbf7d0; background:#f0fdf4; }
.pill.bad { color:#991b1b; border-color:#fecaca; background:#fef2f2; }
.dot { width:9px; height:9px; border-radius:50%; display:inline-block; flex:none; }
.legend { display:flex; flex-wrap:wrap; gap:16px; font-size:12.5px; color:#374151; }
.legend .item { display:flex; align-items:center; gap:7px; }
table { width:100%; border-collapse:collapse; font-size:12.5px; }
th, td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
th { color:var(--muted); font-weight:600; background:#fbfbfc; position:sticky; top:0; }
td.num { text-align:right; font-variant-numeric:tabular-nums; }
tbody tr:hover { background:#f8fafc; }
.mono { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:12px; }
.muted { color:var(--muted); }
.svgbox { background:#fff; border:1px solid var(--line); border-radius:10px; padding:10px; }
svg { display:block; max-width:100%; height:auto; }
details { border:1px solid var(--line); border-radius:10px; background:#fff; padding:10px 14px; }
details > summary { cursor:pointer; font-weight:600; font-size:13.5px; }
details[open] > summary { margin-bottom:10px; }
footer { padding:0 32px 32px; color:var(--muted); font-size:12px; }
code { background:#f3f4f6; padding:1px 5px; border-radius:4px; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:12px; }
.casecard h3 { margin:0 0 2px; font-size:15px; }
.casecard .meta { color:var(--muted); font-size:12.5px; margin-bottom:10px; }
.casecard .rows { display:grid; grid-template-columns:1fr auto; gap:3px 10px; font-size:12.5px; margin-bottom:10px; }
.casecard .rows b { font-variant-numeric:tabular-nums; }
.tag { font-size:11.5px; color:var(--muted); border:1px solid var(--line); border-radius:6px; padding:1px 6px; margin-right:5px; }
.note { font-size:12.5px; color:var(--muted); margin-top:8px; }
.chip { display:inline-block; padding:1px 7px; margin:2px 4px 2px 0; border:1px solid var(--line); border-radius:999px; background:var(--card); font-size:12px; }
.chip b { color:#1d4ed8; }
`;