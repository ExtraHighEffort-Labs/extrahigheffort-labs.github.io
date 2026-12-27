// Each export receives an already projected, privacy-filtered table. No hidden metadata.
import { toDecimal } from '../engine/money.mjs';
import { oneOf } from './input.mjs';
import { toCsv } from './csv.mjs';

function rowsFor(r, privacy, section) {
  const name = (name, label, i) => privacy === 'full' ? name : `${label} ${i + 1}`;
  const value = (n) => n == null ? 'Unknown' : privacy === 'ratios' ? 'Hidden' : typeof n === 'bigint' ? toDecimal(n) : String(n);
  const rows = [];
  const add = (group, label, unit, amount, detail = '') => rows.push([group, label, unit, value(amount), detail]);
  for (const u of r.units) {
    if (u.partial && u.recorded != null) add('Partial', 'Recorded expenses', u.unit, u.recorded, 'Coverage gaps');
    for (const [key, title] of Object.entries({ revenue: 'Sales', cost: 'Expenses', fees: 'Fees', profit: 'Contribution', costChange: 'Expense change', salesChange: 'Sales change' })) {
      add('Results', title, u.unit, u[key], key === 'profit' && u.margin != null ? `${u.margin}% margin` : key === 'cost' ? Object.keys(u.classes).join(', ') : '');
    }
  }
  if (!r.units.length) add('Results', 'No recorded activity', '', null);
  if (section === 'all') {
    r.projects.forEach((p, i) => add('Project', name(p.name, 'Project', i), p.unit, p.profit, 'Contribution'));
    r.budgets.forEach((b, i) => add('Budget', name(b.name, 'Budget', i), b.unit, b.spent, `${b.state} / ${value(b.amount)} / ${b.from}`));
    r.activity.forEach((a) => add('Activity', a.kind, '', null, a.day.slice(0, 10)));
    r.savings.forEach((s, i) => add('Estimate', name(s.name, 'Option', i), s.unit, s.monthly, `Monthly / ${s.confidence} confidence`));
    for (const w of r.windows) for (const u of w.units) add('Cash', `${w.days} days`, u.unit, u.out, `Expected in ${value(u.income)}`);
    r.next.forEach((e, i) => add(e.day, name(e.name, 'Event', i), e.unit ?? '', e.amount, `${e.flow} / ${e.type}`));
  }
  return rows;
}

const xml = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const clip = (s, n) => s.length <= n ? s : s.slice(0, n - 3) + '...';
function visual(title, rows) {
  const height = 152 + rows.length * 32;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 ${height}" width="1000" height="${height}" font-family="system-ui,sans-serif" fill="#16191d" font-size="15">
    <rect width="100%" height="100%" fill="white"/><path stroke="#be173e" stroke-width="5" d="M32 26h56"/>
    <text x="32" y="63" font-weight="700" font-size="24">CostWire / ${xml(title)}</text>
    ${[['Category', 'Measure', 'Unit', 'Amount', 'Basis'], ...rows].map((row, i) => `<g transform="translate(0 ${98 + 32 * i})">
    <rect x="24" y="-22" width="952" height="31" fill="${i % 2 ? '#fff' : '#f4f5f6'}"/>
    ${row.map((s, j) => `<text x="${[32, 150, 414, 670, 690][j]}" text-anchor="${j === 3 ? 'end' : 'start'}" font-weight="${!i || j === 3 ? 650 : 400}">${xml(j === 3 ? s : clip(s, [12, 29, 6, 28, 31][j]))}</text>`).join('')}</g>`).join('')}
    </svg>`;
}

// Built-in PDF fonts keep downloads self-contained. No links, embedded scripts or source data.
function pdf(title, rows) {
  const objects = ['', '<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'];
  const pages = [];
  const text = (x, y, s, size = 9, bold = false) => {
    const safe = String(s).replace(/[^ -~]/g, '?').replace(/[\\()]/g, '\\$&');
    return `BT /F${bold ? 2 : 1} ${size} Tf ${x} ${y} Td (${safe}) Tj ET\n`;
  };
  for (let offset = 0; offset < rows.length; offset += 32) {
    const page = objects.length;
    pages.push(`${page} 0 R`);
    let body = '0.77 0.09 0.24 rg 36 793 40 4 re f\n0.09 0.11 0.15 rg\n';
    body += text(36, 760, 'CostWire', 22, true) + text(36, 738, title, 12);
    [['Category', 'Measure', 'Unit', 'Amount', 'Basis'], ...rows.slice(offset, offset + 32)].forEach((row, i) => {
      const y = 700 - i * 20;
      if (i % 2 === 0) body += `0.95 0.96 0.97 rg 32 ${y - 5} 548 19 re f 0.09 0.11 0.15 rg\n`;
      row.forEach((v, j) => { body += text([36, 105, 244, 274, 412][j], y, j === 3 ? v : clip(v, [12, 23, 5, 28, 29][j]), j === 3 && v.length > 23 ? 7 : 9, !i || j === 3); });
    });
    body += text(36, 30, 'Local financial review   /   Native currencies   /   Savings are estimates') + text(533, 30, `p. ${pages.length}`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 828] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${page + 1} 0 R >>`,
      `<< /Length ${body.length} >>\nstream\n${body}endstream`);
  }
  objects[2] = `<< /Type /Pages /Kids [${pages.join(' ')}] /Count ${pages.length} >>`;
  let file = '%PDF-1.4\n';
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    xref += `${String(file.length).padStart(10, '0')} 00000 n \n`;
    file += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  return Buffer.from(`${file}${xref}trailer\n<< /Root 1 0 R /Size ${objects.length} >>\nstartxref\n${file.length}\n%%EOF\n`, 'ascii');
}

export function briefFile(r, { format = 'csv', privacy = 'masked', section = 'all' }) {
  oneOf(['masked', 'full', 'ratios'], privacy, 'privacy');
  oneOf(['all', 'results'], section, 'section');
  oneOf(['pdf', 'csv', 'svg'], format, 'format');
  const title = `${r.period.from} to ${r.period.to}   /   As of ${r.day}`;
  const rows = rowsFor(r, privacy, section);
  const name = `costwire-${r.cycle}-${r.period.to}.${format}`;
  if (format === 'csv') return { name, type: 'text/csv; charset=utf-8', body: toCsv([['From', 'To', 'As of', 'Category', 'Measure', 'Unit', 'Amount', 'Basis'], ...rows.map((row) => [r.period.from, r.period.to, r.day, ...row])]) };
  return format === 'pdf' ? { name, type: 'application/pdf', body: pdf(title, rows) } : { name, type: 'image/svg+xml', body: visual(title, rows) };
}
