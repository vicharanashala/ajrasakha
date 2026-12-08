/**
 * Shared HTML summary report renderer for Layer 2 & Layer 3 verification suites.
 */

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderStatusBadge(label, isPass) {
  const cls = isPass ? 'pass' : 'fail';
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

export function renderHtmlReport({ title, subtitle = '', cards = [], sections = [] }) {
  const cardHtml = cards
    .map(
      (c) =>
        `<div class="card"><div class="label">${escapeHtml(c.label)}</div><div class="val">${escapeHtml(c.value)}</div></div>`
    )
    .join('\n    ');

  const sectionHtml = sections
    .map((sec) => {
      const headers = sec.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
      const rows = sec.rows
        .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
        .join('\n      ');
      return `<h2>${escapeHtml(sec.title)}</h2>
  <table>
    <thead><tr>${headers}</tr></thead>
    <tbody>
      ${rows}
    </tbody>
  </table>`;
    })
    .join('\n  ');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 24px; background: #0f172a; color: #e2e8f0; }
  h1, h2 { color: #f8fafc; }
  .subtitle { color: #94a3b8; font-size: 13px; margin-top: -6px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin: 16px 0 24px; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 14px; }
  .card .label { font-size: 12px; color: #94a3b8; text-transform: uppercase; }
  .card .val { font-size: 24px; font-weight: 700; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 24px; background: #1e293b; border-radius: 8px; overflow: hidden; }
  th, td { padding: 10px 12px; border-bottom: 1px solid #334155; text-align: left; font-size: 13px; }
  th { background: #0b1220; color: #cbd5e1; }
  code { background: #0b1220; padding: 2px 6px; border-radius: 4px; color: #93c5fd; }
  .badge { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .badge.pass { background: #064e3b; color: #6ee7b7; }
  .badge.fail { background: #7f1d1d; color: #fca5a5; }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  ${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ''}
  <div class="cards">
    ${cardHtml}
  </div>
  ${sectionHtml}
</body>
</html>`;
}
