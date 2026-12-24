// What every chart needs: a scale, a way to point at one day with the mouse, a finger or the
// arrow keys, and the same numbers as a table.
import { isZero, money, shortMoney } from '../lib/format.js';
import { useWidth } from '../lib/hooks.js';
import { cx, html, useEffect, useId, useRef, useState } from '../lib/html.js';
import { Icon } from '../ui/icon.js';

/** Round steps from the lowest to the highest value, zero always among them. */
export function steps(low, high, wanted = 4) {
  const from = Math.min(0, low);
  const to = Math.max(0, high);
  if (from === to) return [0, 1];
  const rough = (to - from) / wanted;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * size).find((n) => n >= rough * 0.999);
  const out = [];
  for (let i = Math.floor(from / step + 1e-9); i * step < to + step * 0.999; i += 1) out.push(Number((i * step).toPrecision(12)));
  return out;
}

/** A path through points, broken where there is none. */
export function pathOf(points) {
  let d = '';
  let down = false;
  for (const p of points) {
    if (!p) { down = false; continue; }
    d += `${down ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
    down = true;
  }
  return d;
}

/** Which of n labels to write so that they do not touch: every k-th, always the last one. */
export function thin(n, room, each) {
  if (n <= 1) return [0];
  const most = Math.max(2, Math.floor(room / each));
  const by = Math.max(1, Math.ceil((n - 1) / (most - 1)));
  const out = [];
  for (let i = 0; i < n; i += by) out.push(i);
  return out;
}

/**
 * The space a chart is drawn in.
 *
 * @param {object} props
 * @param {string} props.label    what the chart shows, for those who cannot see it
 * @param {number} props.count    how many points there are to stop at
 * @param {(i: number) => string} props.say   one point as a sentence
 * @param {(i: number) => any} props.tip      one point as the content of the hint
 * @param {number} props.start    where the arrow keys begin
 * @param {(size: { width: number, height: number, left: number, right: number, top: number, bottom: number, at: number|null }) => any} props.children
 * @param {(i: number, size: object) => number} props.xOf    the middle of a point
 * @param {(i: number) => void} [props.onPick]   what happens when a point is clicked
 */
export function Plot({ label, count, say, tip, start = 0, height = 190, axis = 44, end = 0, top = 10, bottom = 22, xOf, onPick, children }) {
  const [box, width] = useWidth();
  const [at, setAt] = useState(null);
  const [byKey, setByKey] = useState(false);
  const hint = useRef(null);
  const size = { width, height, left: axis, right: Math.max(axis + 1, width - end), top, bottom: height - bottom, at };
  useEffect(() => { if (at !== null && at >= count) setAt(null); }, [count]);

  const nearest = (event) => {
    const x = event.clientX - box.current.getBoundingClientRect().left;
    let best = 0;
    for (let i = 1; i < count; i += 1) if (Math.abs(xOf(i, size) - x) < Math.abs(xOf(best, size) - x)) best = i;
    return best;
  };
  const keys = (event) => {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 7, PageDown: -7 }[event.key];
    if (event.key === 'Enter' && at !== null && onPick) return onPick(at);
    if (event.key === 'Escape' && at !== null) { event.preventDefault(); return setAt(null); }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : by === undefined ? null : (at ?? start) + (at === null ? 0 : by);
    if (next === null) return undefined;
    event.preventDefault();
    setByKey(true);
    return setAt(Math.max(0, Math.min(count - 1, next)));
  };
  // The hint stays inside the chart, on the side with room.
  const x = at === null || !width ? 0 : xOf(at, size);
  const toLeft = x > width * 0.6;
  return html`<div class=${cx('plot', onPick && 'pickable')} ref=${box} style=${{ height: `${height}px` }}
      onPointerMove=${(e) => { if (e.pointerType !== 'touch' || e.buttons) { setByKey(false); setAt(nearest(e)); } }}
      onPointerDown=${(e) => { if (e.pointerType === 'touch') { setByKey(false); setAt(nearest(e)); } }}
      onPointerLeave=${(e) => { if (e.pointerType !== 'touch' && !byKey) setAt(null); }}
      onClick=${(e) => onPick && e.detail > 0 && onPick(nearest(e))}>
    ${width > 0 && html`<svg width=${width} height=${height} role="img" aria-label=${label}>${children(size)}</svg>`}
    <div class="plot-keys" tabindex="0" role="slider" aria-label=${`${label} Arrow keys go from one to the next.`} aria-valuemin="1" aria-valuemax=${count} aria-valuenow=${(at ?? start) + 1} aria-valuetext=${count ? say(at ?? start) : ''}
      onKeyDown=${keys} onBlur=${() => { if (byKey) setAt(null); }}></div>
    ${at !== null && at < count && html`<div ref=${hint} class="plot-tip" style=${toLeft ? { right: `${width - x + 10}px` } : { left: `${x + 10}px` }} aria-hidden="true">${tip(at)}</div>`}
  </div>`;
}

/** Lines across, with what they stand for. The lowest is the ground everything stands on. */
export function Lines({ size, ticks, y, unit }) {
  return html`<g class="plot-lines">${ticks.map((t) => html`<g key=${t}>
    <line x1=${size.left} x2=${size.right} y1=${Math.round(y(t)) + 0.5} y2=${Math.round(y(t)) + 0.5} class=${t === 0 ? 'ground' : undefined} />
    <text x=${size.left - 8} y=${y(t) + 3.5} text-anchor="end">${shortMoney(t, unit)}</text></g>`)}</g>`;
}

/** A chart with its title, what the colors mean, and the numbers as a table. */
export function Figure({ title, note, controls, legend, table, old, children }) {
  const id = useId();
  const [asTable, setAsTable] = useState(false);
  return html`<figure class=${cx('figure', old && 'old')} aria-labelledby=${id}>
    <figcaption>
      <h2 id=${id}>${title}</h2>
      ${note && html`<span class="quiet">${note}</span>`}
      <div class="row push">${controls}
        <button type="button" class="icon-button small" aria-pressed=${String(asTable)} aria-label=${asTable ? 'Show as chart' : 'Show as table'} data-tip=${asTable ? 'Show as chart' : 'Show as table'} onClick=${() => setAsTable(!asTable)}><${Icon} name=${asTable ? 'line' : 'table'} size=${15} /></button>
      </div>
    </figcaption>
    ${asTable ? html`<div class="figure-table table-box" tabindex="0" role="region" aria-labelledby=${id}>${table()}</div>` : html`${children}${legend}`}
  </figure>`;
}

/** Days that are not fully known, in words: something failed, or nobody was looking yet. */
export const UNKNOWN = { gap: 'Not everything could be read', early: 'Not every account was read yet' };
export const unknownOf = (point) => (point.gap ? 'gap' : point.early ? 'early' : null);
/** What was found, as text. Where something could not be read, finding nothing does not mean that nothing was spent. */
export const found = (net, unit, unsure) => (unsure && isZero(net) ? 'unknown' : money(net, unit));

/** What the marks of a chart mean. */
export const Legend = ({ items }) => html`<ul class="legend">${items.filter(Boolean).map(([kind, text, color]) => html`<li key=${text}><i class=${`key-${kind}`} style=${color ? { '--c': color } : undefined}></i>${text}</li>`)}</ul>`;
