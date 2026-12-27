// One zero-based scale for both money series. Numbers are converted only for SVG coordinates.
// Every point has a keyboard target and the same values are available in a table.
import { html, useId, useState } from '../lib/html.js';
import { useWidth } from '../lib/hooks.js';
import { sum } from '/costwire/demo/program/engine/money.mjs';
import { amount, plain, shortMoney, share } from '../lib/format.js';
import { Icon, Mark } from '../ui/icon.js';
import { Grid, cash } from '../ui/finance.js';
import { href } from '../lib/router.js';

const colors = ['var(--series-a)', 'var(--series-b)', 'var(--series-c)', 'var(--series-d)', 'var(--series-e)', 'var(--series-f)'];
const available = (v) => v !== null && v !== undefined;
function sections(points, key, x, y) {
  const parts = [];
  let current = [];
  for (const [i, p] of points.entries()) {
    if (available(p[key])) current.push([x(i), y(plain(p[key]))]);
    else if (current.length) { parts.push(current); current = []; }
  }
  if (current.length) parts.push(current);
  return parts;
}

export function Trace({ values }) {
  const visible = values.filter(available).map(plain);
  if (visible.length < 2) return null;
  const low = Math.min(0, ...visible);
  const high = Math.max(0, ...visible);
  const parts = sections(values.map((v) => ({ v })), 'v', (i) => i * 84 / (values.length - 1), (v) => 27 - (v - low) * 24 / (high - low || 1));
  return html`<svg class="trace" viewBox="0 0 85 30" aria-hidden="true">
    ${parts.map((part) => html`<path d=${'M' + part.join('L')} fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />`)}
  </svg>`;
}

export function Performance({ title, unit, points, lines, controls, marker, tableTitle = 'Values by date', footer }) {
  const [box, measured] = useWidth();
  const [index, select] = useState(null);
  const [table, show] = useState(false);
  const [muted, mute] = useState(null);
  const id = useId().replace(/[^a-z0-9]/gi, '');
  const width = Math.max(225, measured || 560);
  const height = width < 430 ? 184 : 210;
  const left = width < 430 ? 48 : 60;
  const bottom = height - 24;
  const end = width - 16;
  const series = lines.map(([key, name], i) => ({ key, name, color: colors[i] })).filter((s) => points.some((p) => available(p[s.key])));
  const active = series.filter((s) => s.key !== muted || series.length === 1);
  const all = points.flatMap((p) => active.flatMap(({ key }) => available(p[key]) ? [plain(p[key])] : []));
  const high = Math.max(0, ...all);
  const low = Math.min(0, ...all);
  const estimate = (high - low || 1) / 4;
  const base = 10 ** Math.floor(Math.log10(estimate));
  const step = base * [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((v) => v * base >= estimate);
  const max = high === 0 && !low ? 4 : Math.ceil(high / step);
  const min = Math.floor(low / step);
  const ticks = Array.from({ length: max - min + 1 }, (_, i) => (i + min) * step);
  const x = (i) => left + (end - left) * (points.length > 1 ? i / (points.length - 1) : .5);
  const y = (v) => bottom - (v / step - min) / (max - min) * (bottom - 13);
  const focus = Math.min(points.length - 1, index ?? points.length - 1);
  const picked = points[focus];
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor((end - left) / 65))));
  const label = (p) => [p.name, ...series.map((s) => `${s.name} ${cash(p[s.key], unit)}`), p.partial ? 'Partial' : ''].filter(Boolean).join(', ');
  const move = (e) => {
    const offset = e.clientX - box.current.getBoundingClientRect().left;
    select(Math.min(points.length - 1, Math.max(0, Math.round((offset - left) / (end - left) * (points.length - 1)))));
  };
  return html`<figure class="surface perf">
    <figcaption class="panel-title"><h2>${title}</h2><div class="panel-actions">${controls}
      <button type="button" class="icon-button" aria-label=${table ? 'Show financial chart' : 'Show financial table'} aria-pressed=${table} onClick=${() => show(!table)}><${Icon} name=${table ? 'chart' : 'table'} /></button>
    </div></figcaption>
    ${!series.length || !picked ? html`<p class="soft">No recorded amounts for these dates.</p>` : html`
      <div class="perf-legend">${series.map((s) => html`<button type="button" aria-pressed=${active.includes(s)} disabled=${series.length === 1}
        onClick=${() => mute(muted === s.key ? null : s.key)}><i style=${{background:s.color}}></i>${s.name}</button>`)}
        <span class="perf-date">${picked.name}${picked.partial && ' · Partial'}</span></div>
      ${!table && html`<div class="perf-values">${active.map((s) => html`<span><i style=${{background:s.color}}></i>${cash(picked[s.key], unit)}</span>`)}</div>`}
      <div ref=${box} class="graph-area" hidden=${table} onPointerMove=${move} onPointerDown=${move} onPointerLeave=${(e) => { if (e.pointerType === 'mouse' && !box.current.contains(document.activeElement)) select(null); }}>
        <svg viewBox=${`0 0 ${width} ${height}`} width="100%" height=${height} aria-hidden="true" preserveAspectRatio="none">
          <defs>${series.map((s) => html`<linearGradient id=${id + s.key} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color=${s.color} stop-opacity=".16" /><stop offset="100%" stop-color=${s.color} stop-opacity=".015" />
          </linearGradient>`)}</defs>
          ${ticks.map((v) => html`<g>
            <line x1=${left} x2=${end} y1=${y(v)} y2=${y(v)} stroke="var(--line)" stroke-dasharray=${v ? '3 3' : undefined} />
            <text x=${left - 9} y=${y(v) + 4} text-anchor="end">${shortMoney(v, unit)}</text></g>`)}
          ${points.map((p, i) => (i === points.length - 1 || (i % every === 0 && i <= points.length - every - 1)) && html`<text x=${x(i)} y=${height - 4} text-anchor=${i === points.length - 1 ? 'end' : i ? 'middle' : 'start'}>${p.tick ?? p.name}</text>`)}
          ${active.map((s) => sections(points, s.key, x, y).map((part) => {
            const d = 'M' + part.join('L');
            return html`<path d=${`${d} L${part.at(-1)[0]},${y(0)} L${part[0][0]},${y(0)} Z`} fill=${`url(#${id}${s.key})`} />
              <path d=${d} fill="none" stroke=${s.color} stroke-width="2.45" stroke-linecap="round" stroke-linejoin="round" />
              ${part.length === 1 && html`<circle cx=${part[0][0]} cy=${part[0][1]} r="3" fill=${s.color} />`}`;
          }))}
          ${marker != null && marker >= 0 && marker < points.length && html`<line x1=${x(marker)} x2=${x(marker)} y1="10" y2=${bottom} stroke="var(--good)" stroke-dasharray="5 3" />`}
          ${index !== null && html`<line x1=${x(focus)} x2=${x(focus)} y1="10" y2=${bottom} stroke="var(--field)" stroke-dasharray="3 3" />`}
          ${active.map((s) => available(picked[s.key]) && html`<circle cx=${x(focus)} cy=${y(plain(picked[s.key]))} r="4.6" fill=${s.color} stroke="var(--page)" stroke-width="2" />`)}
        </svg>
        <input type="range" min="0" max=${points.length - 1} step="1" value=${focus} aria-label=${`Inspect ${title}`} aria-valuetext=${label(picked)}
          onInput=${(e) => select(Number(e.target.value))} onBlur=${() => select(null)} />
      </div>
      ${table && html`<${Grid} title=${tableTitle} cols=${['Period', ...series.map((s) => s.name), 'Coverage']}
        rows=${points.map((p) => [p.name, ...series.map((s) => cash(p[s.key], unit)), p.partial ? 'Partial' : '—'])} />`}
      ${footer}
    `}
  </figure>`;
}

export function Mix({ rows, unit, to, partial, title = 'Cost breakdown' }) {
  const [pick, set] = useState(null);
  const positive = rows.filter((r) => available(r.amount) && plain(r.amount) > 0);
  const denominator = plain(sum(positive.map((r) => amount(r.amount))));
  const focus = positive.find((r) => r.key === pick);
  let offset = 0;
  const arcs = positive.map((r, i) => {
    const fraction = plain(r.amount) / denominator;
    const start = offset;
    offset += fraction * 100;
    return { ...r, color: colors[Math.min(i, 5)], start, length: fraction * 100 };
  });
  return html`<section class="surface mix">
    <div class="panel-title"><h2>${title}</h2>${to && html`<a class="arrow-link" href=${to}>See all <${Icon} name="right" size=${13} /></a>`}</div>
    ${arcs.length ? html`<div class="mix-body"><div class="ring">
      <svg viewBox="0 0 120 120" aria-hidden="true">${arcs.map((r) => html`<circle cx="60" cy="60" r="50" fill="none" pathLength="100"
        transform="rotate(-90 60 60)" stroke=${r.color} stroke-width=${focus?.key === r.key ? 17 : 13}
        stroke-dasharray=${`${arcs.length > 1 ? Math.max(r.length * .8, r.length - .55) : 100} 100`} stroke-dashoffset=${-r.start} />`)}</svg>
      <div><strong>${focus ? share(plain(focus.amount), denominator) : arcs.length}</strong><span>${focus?.name ?? (arcs.length === 1 ? 'Service' : 'Services')}</span></div>
    </div><ul class="mix-rows">${arcs.map((r) => html`<li><a href=${r.to ?? href(r.key === 'fixed' ? '/costs' : '/spend', r.key === 'fixed' ? {} : { provider: r.key })}
      onPointerEnter=${() => set(r.key)} onPointerLeave=${() => set(null)} onFocus=${() => set(r.key)} onBlur=${() => set(null)}>
      <i style=${{ background: r.color }}></i>${r.brand && html`<${Mark} provider=${r.key} class="small" />`}
      <span class="cut">${r.name}</span><span class="mix-share">${share(plain(r.amount), denominator)}</span><b>${cash(r.amount,unit)}</b>
    </a></li>`)}</ul></div>
    <p class="mix-note">${partial ? 'Partial coverage · ' : ''}Share of positive costs after credits</p>` : html`<p class="soft">No positive charges in this currency.</p>`}
  </section>`;
}
