/**
 * `docs/findings.md` 的索引生成（F124）。
 *
 * 为什么需要：findings.md 已 5200+ 行、122 条，没有目录；想找"之前那条关于 `fill` 语义的结论"只能全文搜。
 * 这里从 `## F编号 · 标题` 标题与紧随的 `**状态：…**` 行生成一张索引表，机械、不手写。
 */

/**
 * @param {string} text findings.md 全文
 * @returns {{n:string,title:string,status:string}[]}
 */
export function parseFindingsIndex(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^## (F\d+) · (.+?)\s*$/.exec(lines[i]);
    if (!m) continue;
    let status = '';
    for (let j = i + 1; j < lines.length && j < i + 12; j++) {
      if (/^## F\d+ · /.test(lines[j])) break;
      const s = /\*\*状态：(.+?)\*\*/.exec(lines[j]);
      if (s) { status = s[1].trim(); break; }
    }
    rows.push({ n: m[1], title: m[2].trim(), status });
  }
  return rows;
}

/** 生成整份 markdown（带分组：每 20 条一组，便于定位） */
export function buildFindingsIndex(text) {
  const rows = parseFindingsIndex(text);
  const out = [];
  out.push('# Findings 索引（自动生成，勿手改）');
  out.push('');
  out.push('> 由 `node tools/findings-index.mjs` 从 [`findings.md`](findings.md) 的 `## F…` 标题与 `**状态：…**` 行生成；');
  out.push('> `node tools/findings-index.mjs --check` 只比对不写。共 ' + rows.length + ' 条。');
  out.push('');
  out.push('| # | 标题 | 状态 |');
  out.push('|---|---|---|');
  for (const r of rows) {
    const status = (r.status || '（无状态行）').replace(/\|/g, '\\|');
    const title = r.title.replace(/\|/g, '\\|');
    out.push(`| **${r.n}** | ${title} | ${status} |`);
  }
  out.push('');
  return `${out.join('\n')}`;
}
