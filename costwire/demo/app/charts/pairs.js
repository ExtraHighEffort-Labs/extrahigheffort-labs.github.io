// Two amounts side by side for every month: what came in, and what it cost.
import { abs, add, amount, isNegative, isZero, monthName, money, plain, rough, shortMoney, shortMonth } from '../lib/format.js';
import { html } from '../lib/html.js';
import { bar } from './bars.js';
import { Figure, found, Legend, Lines, Plot, steps, thin, UNKNOWN, unknownOf } from './frame.js';

/**
 * @param {object} props
 * @param {string} props.unit
 * @param {{ day: string, net: string, cost: string, netAhead: string, costAhead: string, gap?: boolean, early?: boolean }[]} props.points   gap and early: not all of its costs are known
 * @param {[string, string]} props.names     what the two bars are
 * @param {(point: object) => void} [props.onPick]
 */
export function PairChart({ unit, points, names, title, note, controls, onPick, pickText, old, height = 180 }) {
  const SIDES = [['net', 'netAhead', names[0], 'var(--c-blue)'], ['cost', 'costAhead', names[1], 'var(--ink-2)']];
  const values = points.map((p) => SIDES.map(([now, ahead]) => ({ now: plain(p[now]), ahead: Math.max(0, plain(p[ahead])) })));
  const all = values.flat();
  const ticks = steps(Math.min(...all.map((v) => v.now)), Math.max(...all.map((v) => Math.max(0, v.now) + v.ahead)), 3);
  const wide = Math.max(...ticks.map((t) => shortMoney(t, unit).length));
  const count = points.length;
  const xOf = (i, s) => s.left + ((s.right - s.left) * (i + 0.5)) / count;
  const guessed = all.some((v) => v.ahead > 0);
  // What came in is entered or read by itself. It is the costs that days can be missing from.
  const text = (p, key) => found(p[key], unit, key === 'cost' && unknownOf(p));
  const left = (p) => add(p.net, -amount(p.cost));
  const isOpen = (p) => isZero(p.cost) && unknownOf(p);
  const more = (p, key) => (plain(p[key]) > 0 ? `, about ${money(p[key], unit)} more expected` : '');

  const say = (i) => { const p = points[i]; return `${monthName(p.day)}: ${names[0]} ${text(p, 'net')}${more(p, 'netAhead')}. ${names[1]} ${text(p, 'cost')}${unknownOf(p) ? `, ${UNKNOWN[unknownOf(p)].toLowerCase()}` : ''}${more(p, 'costAhead')}.`; };
  const tip = (i) => {
    const p = points[i];
    return html`<strong>${monthName(p.day)}</strong><dl>${SIDES.map(([now, ahead, name, color]) => html`<dt key=${now}><i class="dot" style=${{ '--c': color }}></i>${name}</dt><dd>${text(p, now)}</dd>${plain(p[ahead]) > 0 && html`<dt class="quiet">more expected</dt><dd class="quiet">${rough(p[ahead], unit)}</dd>`}`)}
      ${!isOpen(p) && html`<dt>${isNegative(left(p)) ? 'Short by' : 'Left'}</dt><dd>${money(abs(left(p)), unit)}</dd>`}</dl>${unknownOf(p) && html`<p class=${p.gap ? 'warn' : 'quiet'}>${UNKNOWN[unknownOf(p)]}</p>`}${onPick && pickText && html`<p class="quiet">${pickText}</p>`}`;
  };
  const table = () => html`<table class="table dense"><thead><tr><th scope="col">Month</th>${SIDES.map(([now, , name]) => html`<th key=${now} scope="col" class="n">${name}</th>`)}<th scope="col" class="n">Left</th></tr></thead>
    <tbody>${points.map((p) => html`<tr key=${p.day}><th scope="row" class="nowrap">${monthName(p.day)}${unknownOf(p) && html` <span class=${p.gap ? 'warn' : 'quiet'}>${p.gap ? 'incomplete' : 'at least'}</span>`}</th><td class="n">${text(p, 'net')}</td><td class="n">${text(p, 'cost')}</td><td class="n">${isOpen(p) ? 'unknown' : money(left(p), unit)}</td></tr>`)}</tbody></table>`;
  const legend = html`<${Legend} items=${[...SIDES.map(([, , name, color]) => ['fill', name, color]), guessed && ['ahead', 'Expected'], ...['gap', 'early'].map((kind) => points.some((p) => unknownOf(p) === kind) && [kind, UNKNOWN[kind]])]} />`;

  return html`<${Figure} title=${title} note=${note} controls=${controls} legend=${legend} table=${table} old=${old}>
    <${Plot} label=${`${title}.`} count=${count} start=${count - 1} say=${say} tip=${tip} height=${height} axis=${Math.max(34, wide * 6.6 + 10)} xOf=${xOf} onPick=${onPick && ((i) => onPick(points[i]))}>${(s) => {
      const y = (v) => s.bottom - ((v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (s.bottom - s.top);
      const slot = (s.right - s.left) / count;
      const width = Math.max(2, Math.min(16, slot * 0.34));
      return html`<${Lines} size=${s} ticks=${ticks} y=${y} unit=${unit} />
        ${s.at !== null && html`<rect class="column" x=${s.left + slot * s.at} width=${slot} y=${s.top} height=${s.bottom - s.top} />`}
        ${thin(count, s.right - s.left, 44).map((i, n) => html`<text key=${i} class="when" x=${xOf(i, s)} y=${s.height - 5} text-anchor="middle">${n === 0 || points[i].day.slice(5, 7) === '01' ? `${shortMonth(points[i].day)} ${points[i].day.slice(2, 4)}` : shortMonth(points[i].day)}</text>`)}
        ${values.map((pair, i) => html`<g key=${points[i].day}>${pair.map((v, side) => {
          const x = xOf(i, s) + (side ? 1 : -1 - width);
          const from = y(Math.max(0, v.now));
          const solid = bar(x, y(0), y(v.now), width, v.ahead > 0 && v.now >= 0 ? 0 : 3);
          const dashed = v.ahead > 0 && bar(x + 0.5, from - (v.now > 0 ? 1 : 0), y(Math.max(0, v.now) + v.ahead), width - 1, 3);
          return html`${solid && html`<path d=${solid} fill=${SIDES[side][3]} />`}${dashed && html`<path class="ahead" d=${dashed} />`}`;
        })}${unknownOf(points[i]) && html`<rect class=${unknownOf(points[i])} x=${s.left + slot * i} width=${slot} y=${s.bottom + 1} height="3" />`}</g>`)}`;
    }}</${Plot}>
  </${Figure}>`;
}
