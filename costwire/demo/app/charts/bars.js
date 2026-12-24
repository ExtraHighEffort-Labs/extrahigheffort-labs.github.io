// What every day, week or month cost. One color for one thing; a color each when the bars are
// split, with the smallest ones together at the end.
import { bucketName, isZero, money, plain, rough, shortDay, shortMoney, shortMonth } from '../lib/format.js';
import { cx, html } from '../lib/html.js';
import { Figure, found, Legend, Lines, Plot, steps, thin, UNKNOWN, unknownOf } from './frame.js';

const GAP = 2;

/** A bar with round corners at the end that says how much. */
export function bar(x, y0, y1, width, round) {
  const up = y1 < y0;
  const r = Math.min(round, width / 2, Math.abs(y1 - y0));
  if (Math.abs(y1 - y0) < 0.5) return null;
  if (!r) return `M${x} ${y0}V${y1}H${x + width}V${y0}Z`;
  const s = up ? 1 : -1;
  return `M${x} ${y0}V${y1 + r * s}Q${x} ${y1} ${x + r} ${y1}H${x + width - r}Q${x + width} ${y1} ${x + width} ${y1 + r * s}V${y0}Z`;
}

const under = (point, interval, first) => (interval === 'month' ? (first || point.day.slice(5, 7) === '01' ? `${shortMonth(point.day)} ${point.day.slice(0, 4)}` : shortMonth(point.day)) : interval === 'week' || first || point.day.endsWith('-01') ? shortDay(point.day) : String(Number(point.day.slice(8))));

/**
 * @param {object} props
 * @param {{ unit: string, points: object[] }} props.series
 * @param {'day'|'week'|'month'} props.interval
 * @param {{ key: string, name: string, color: string }[]} [props.parts]  what the bars are split into, biggest first
 * @param {(point: object) => void} [props.onPick]
 */
export function BarChart({ series, interval, today, parts = null, title, note, controls, onPick, old, height = 190, pickText }) {
  const { unit, points } = series;
  const count = points.length;
  // Bars that are split carry their parts from the biggest at the bottom to the rest on top.
  const rest = parts && points.some((p) => p.parts.some((part) => part.key === 'rest')) && { key: 'rest', name: 'Everything else', color: 'var(--c-rest)' };
  const all = parts && [...parts, ...(rest ? [rest] : [])];
  const cut = (p) => all?.map((part) => {
    const net = p.parts.find((x) => x.key === part.key)?.net ?? '0';
    return { ...part, net, value: plain(net) };
  });
  const values = points.map((p) => ({ net: plain(p.net), ahead: plain(p.expectedNet), parts: cut(p) }));
  const topOf = (v) => (v.parts ? v.parts.reduce((sum, part) => sum + Math.max(0, part.value), 0) : Math.max(0, v.net)) + Math.max(0, v.ahead);
  const lowOf = (v) => (v.parts ? v.parts.reduce((sum, part) => sum + Math.min(0, part.value), 0) : Math.min(0, v.net));
  const ticks = steps(Math.min(...values.map(lowOf)), Math.max(...values.map(topOf)), 3);
  const wide = Math.max(...ticks.map((t) => shortMoney(t, unit).length));
  const xOf = (i, s) => s.left + ((s.right - s.left) * (i + 0.5)) / count;
  const start = Math.max(0, points.findLastIndex((p) => p.day <= today));
  const guessed = points.some((p) => plain(p.expectedNet) > 0);
  // Today has only begun: nothing until now is not nothing.
  const spent = (p) => (p.day <= today && today <= p.to && isZero(p.net) && !unknownOf(p) ? 'nothing yet' : found(p.net, unit, unknownOf(p)));

  const say = (i) => {
    const p = points[i];
    const ahead = plain(p.expectedNet) > 0 ? `${p.future ? 'about' : ', and about'} ${money(p.expectedNet, unit)}${p.future ? ' expected' : ' more expected'}` : '';
    const split = all ? `. ${values[i].parts.filter((part) => part.value > 0.005).map((part) => `${part.name} ${shortMoney(part.value, unit)}`).join(', ')}` : '';
    return `${bucketName(p, interval)}: ${p.future ? '' : spent(p)}${ahead}${unknownOf(p) ? `, ${UNKNOWN[unknownOf(p)].toLowerCase()}` : ''}${p.future ? '' : split}`;
  };
  const tip = (i) => {
    const p = points[i];
    const pieces = values[i].parts?.filter((part) => Math.abs(part.value) > 0.004).sort((a, b) => b.value - a.value);
    return html`<strong>${bucketName(p, interval)}</strong>
      <dl>${!p.future && html`<dt>${pieces?.length ? 'Together' : 'Spent'}</dt><dd>${spent(p)}</dd>`}
        ${plain(p.expectedNet) > 0 && html`<dt>${p.future ? 'Expected, about' : 'More expected, about'}</dt><dd>${money(p.expectedNet, unit)}</dd>`}
        ${!p.future && pieces?.map((part) => html`<dt key=${part.key}><i class="dot" style=${{ '--c': part.color }}></i>${part.name}</dt><dd>${shortMoney(part.value, unit)}</dd>`)}</dl>
      ${unknownOf(p) && html`<p class=${p.gap ? 'warn' : 'quiet'}>${UNKNOWN[unknownOf(p)]}</p>`}${onPick && !p.future && pickText && html`<p class="quiet">${pickText}</p>`}`;
  };
  const table = () => html`<table class="table dense"><thead><tr><th scope="col">${{ day: 'Day', week: 'Week', month: 'Month' }[interval]}</th><th scope="col" class="n">Spent</th>${guessed && html`<th scope="col" class="n">Expected</th>`}${all?.map((p) => html`<th key=${p.key} scope="col" class="n">${p.name}</th>`)}</tr></thead>
    <tbody>${points.map((p, i) => html`<tr key=${p.day}><th scope="row" class="nowrap">${bucketName(p, interval)}${unknownOf(p) && html` <span class=${p.gap ? 'warn' : 'quiet'}>${p.gap ? 'incomplete' : 'at least'}</span>`}</th><td class="n">${p.future ? '—' : spent(p)}</td>${guessed && html`<td class="n">${plain(p.expectedNet) > 0 ? rough(p.expectedNet, unit) : ''}</td>`}
      ${values[i].parts?.map((part) => html`<td key=${part.key} class="n">${money(part.net, unit)}</td>`)}</tr>`)}</tbody></table>`;

  const legend = html`<${Legend} items=${[
    ...(all ?? []).map((p) => ['fill', p.name, p.color]), guessed && ['ahead', 'Expected'], ...['gap', 'early'].map((kind) => points.some((p) => unknownOf(p) === kind) && [kind, UNKNOWN[kind]]),
  ]} />`;
  return html`<${Figure} title=${title} note=${note} controls=${controls} legend=${legend} table=${table} old=${old}>
    <${Plot} label=${`${title}.`} count=${count} start=${start} say=${say} tip=${tip} height=${height} axis=${Math.max(34, wide * 6.6 + 10)} xOf=${xOf} onPick=${onPick && ((i) => !points[i].future && onPick(points[i]))}>${(s) => {
      const y = (v) => s.bottom - ((v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (s.bottom - s.top);
      const slot = (s.right - s.left) / count;
      const width = Math.max(1, Math.min(24, slot - Math.max(GAP, slot * 0.22)));
      return html`
        <${Lines} size=${s} ticks=${ticks} y=${y} unit=${unit} />
        ${s.at !== null && html`<rect class="column" x=${s.left + slot * s.at} width=${slot} y=${s.top} height=${s.bottom - s.top} />`}
        ${thin(count, s.right - s.left, interval === 'day' ? 40 : 58).map((i, n) => html`<text key=${i} class="when" x=${xOf(i, s)} y=${s.height - 5} text-anchor="middle">${under(points[i], interval, n === 0)}</text>`)}
        ${values.map((v, i) => {
          const x = xOf(i, s) - width / 2;
          const pieces = [];
          let up = 0;
          let down = 0;
          const list = v.parts ? v.parts.filter((p) => Math.abs(p.value) > 1e-9) : [{ key: 'all', value: v.net, color: 'var(--ink-2)' }];
          list.forEach((part, n) => {
            const from = part.value >= 0 ? up : down;
            const to = from + part.value;
            if (part.value >= 0) up = to; else down = to;
            const lift = from !== 0 && Math.abs(y(from) - y(to)) > GAP * 1.5 ? GAP / 2 : 0;
            const topmost = n === list.length - 1 && !(v.ahead > 0);
            const d = bar(x, y(from) - lift, y(to), width, topmost ? 3 : 0);
            if (d) pieces.push(html`<path key=${part.key} d=${d} fill=${part.color} />`);
          });
          if (v.ahead > 0) {
            const d = bar(x + 0.5, y(up) - (up ? 1 : 0), y(up + v.ahead), width - 1, 3);
            if (d) pieces.push(html`<path key="ahead" class="ahead" d=${d} />`);
          }
          return html`<g key=${points[i].day}>${pieces}${unknownOf(points[i]) && html`<rect class=${unknownOf(points[i])} x=${xOf(i, s) - slot / 2} width=${slot} y=${s.bottom + 1} height="3" />`}</g>`;
        })}`;
    }}</${Plot}>
  </${Figure}>`;
}

/** A row of small bars without numbers, next to the number they lead to. Many days share a bar, and all bars are one shape: a table can have a hundred of these. */
export function Spark({ values: days, width = 72, height = 20, label, grows }) {
  if (!days?.length) return null;
  const by = Math.ceil(days.length / Math.floor(width / 2.7));
  const values = Array.from({ length: Math.ceil(days.length / by) }, (_, i) => days.slice(i * by, (i + 1) * by).reduce((sum, v) => sum + v, 0));
  const high = Math.max(...values, 0);
  const base = html`<line x1="0" x2="100" y1=${height - 0.5} y2=${height - 0.5} />`;
  const look = cx('spark', grows && 'grows');
  // A hundred wide whatever the width is, because a wide table makes it larger
  const box = { class: look, width, height, viewBox: `0 0 100 ${height}`, preserveAspectRatio: 'none' };
  if (high <= 0) return html`<svg ...${box} aria-hidden="true">${base}</svg>`;
  const slot = 100 / values.length;
  const thick = Math.min(Math.max(1, Math.min(4, width / values.length - 1)) / width * 100, slot);
  const bar = (v, i) => {
    if (v <= 0) return '';
    const h = Math.max(1, (v / high) * (height - 1)).toFixed(2);
    return `M${(i * slot + (slot - thick) / 2).toFixed(2)} ${height}v-${h}h${thick.toFixed(2)}v${h}z`;
  };
  return html`<svg ...${box} role=${label ? 'img' : undefined} aria-label=${label} aria-hidden=${label ? undefined : 'true'}><path d=${values.map(bar).join('')} />${base}</svg>`;
}
