// An exact, balanced split from dashboard.mjs. Only coordinates use floating point.
// The center is a common pool. No project-to-provider attribution is inferred here.
import { html, useId, useState } from '../lib/html.js';
import { useRemembered } from '../lib/hooks.js';
import { useApp } from '../lib/app.js';
import { href } from '../lib/router.js';
import { amount, plain, range, share } from '../lib/format.js';
import { cash, pct } from '../ui/finance.js';
import { Icon } from '../ui/icon.js';

const HEIGHT = 212;
const MASS = 102;
const TOP = (HEIGHT - MASS) / 2;
const colors = { left: '#68f3c5', cost: '#9d95ff', fees: '#ffc982', loss: '#ff98ab', sales: '#83b9ff' };
const sources = ['#7baaff', '#b9a1ff', '#65d5ec'];
const labels = { left: 'Costs and processing fees deducted', cost: 'Tracked costs after credits', fees: 'Payment processing', loss: 'Sales did not cover expenses', sales: 'Sales after refunds and discounts' };

function lanes(rows, total, inbound) {
  const spacing = (HEIGHT - MASS) / rows.length;
  let offset = 0;
  return rows.map((row, i) => {
    const height = MASS * plain(row.value) / plain(total);
    const edge = offset + (i + .5) * spacing;
    const center = TOP + offset;
    offset += height;
    const y1 = inbound ? edge : center;
    const y2 = inbound ? center : edge;
    const x1 = inbound ? 8 : 265;
    const x2 = inbound ? 255 : 512;
    const curve = (a, b, start, end) => `C${a + (b - a) * .48},${start} ${a + (b - a) * .52},${end} ${b},${end}`;
    const path = (p) => `M${x1},${y1+p} ${curve(x1, x2, y1+p, y2+p)}`;
    const fill = `${path(0)} L${x2},${y2+height} ${curve(x2, x1, y2+height, y1+height)} Z`;
    const color = colors[row.kind] ?? sources[i];
    return { ...row, name: row.key === 'none' ? 'Unassigned' : row.name, id: (inbound ? 'in' : 'out') + i, color, fill,
      inbound, height, middle: edge + height / 2, endpoint: inbound ? x1 : x2, path, index: i };
  });
}

function Ribbon({ id, lane: r, picked, highlight }) {
  const shade = id + r.id;
  const hue = '#789aff';
  const lines = Math.max(2, Math.round(r.height / 5));
  return html`<g class=${picked && picked !== r.id ? 'wire-dim' : 'wire-ribbon'} onPointerEnter=${() => highlight(r.id)} onPointerLeave=${() => highlight(null)}>
    <defs><linearGradient id=${shade} x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color=${r.inbound ? r.color : hue} stop-opacity=${r.inbound ? '.52' : '.25'}/>
      <stop offset=".57" stop-color=${r.inbound ? hue : r.color} stop-opacity=".2"/>
      <stop offset="1" stop-color=${r.inbound ? hue : r.color} stop-opacity=${r.inbound ? '.25' : '.54'}/>
    </linearGradient></defs>
    <path d=${r.fill} fill=${`url(#${shade})`} stroke=${r.color} stroke-opacity=".49" stroke-width=".85" />
    ${Array.from({length:lines}, (_, i) => html`<path d=${r.path(r.height * (i + 1) / (lines + 1))} stroke=${r.color} fill="none" stroke-width=".6" stroke-opacity=".29" />`)}
    <path d=${r.path(r.height / 2)} class="wire-pulse" stroke=${r.color} stroke-width="1.8" fill="none" pathLength="100" stroke-dasharray="1.3 98.7" stroke-linecap="round" style=${{animationDelay: `-${.45 + r.index * 1.2 + (r.inbound ? 0 : 2)}s`}}/>
    <rect x=${r.endpoint - 3.25} y=${r.middle - Math.max(3, r.height / 2)} width="6.5" height=${Math.max(6, r.height)} rx="3.25" fill=${r.color}/>
  </g>`;
}

function FlowGraphic({ data: d, picked, highlight }) {
  const { workspace } = useApp();
  const id = useId().replace(/[^a-zA-Z0-9]/g,'') + 'flow';
  const { incoming, outgoing, total } = d.flow;
  const from = lanes(incoming, total, true);
  const to = lanes(outgoing, total, false);
  const negative = amount(d.summary.left) < 0n;
  const link = (r) => {
    if (r.kind === 'project') return r.key === 'none' ? '/projects/assign' : workspace.to('/', r.key);
    return workspace.to(({ sales: '/revenue', left: '/simulate', cost: '/spend', fees: '/revenue', loss: '/simulate' })[r.kind]);
  };
  const column = (rows) => html`<div class="flow-labels">${rows.map((r) => html`<a class=${picked === r.id ? 'focused' : ''} href=${href(link(r))}
      onFocus=${() => highlight(r.id)} onBlur=${() => highlight(null)} onPointerEnter=${() => highlight(r.id)} onPointerLeave=${() => highlight(null)}
      style=${{top: `${Math.min(89, Math.max(11, (r.middle / HEIGHT) * 100))}%`, '--wire-tone':r.color}}>
      <small>${r.name}</small><strong>${cash(r.value, d.unit)}</strong></a>`)}</div>`;
  const selected = [...from, ...to].find((r) => r.id === picked);
  return html`<div class="wire-diagram">
    <div class="wire-visual">${column(from)}
      <div class="wire-canvas">
        <svg viewBox=${`0 0 520 ${HEIGHT}`} width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">
          ${[...from, ...to].map((lane) => html`<${Ribbon} key=${lane.id} id=${id} lane=${lane} picked=${picked} highlight=${highlight} />`)}
          <rect class="flow-core" x="257" width="6" y=${TOP} height=${MASS} rx="3" fill="#b6ccff" />
        </svg>
        <div class="pool"><span>${negative ? 'Sales + gap' : 'Revenue'}</span><b>${cash(total,d.unit)}</b></div>
      </div>
      ${column(to)}
    </div>
    <div class="wire-foot">${selected
      ? html`<span>${selected.name} · ${share(plain(selected.value), plain(total))} of ${negative ? 'funding' : 'revenue'}</span><span>${labels[selected.kind] ?? 'Project sales'}</span>`
      : html`<span>${negative ? 'Sales and shortfall' : 'Revenue by project'}</span><span>${d.unit} · ${range(d.period.from,d.period.through,{today:d.period.today})}</span>`}</div>
  </div>`;
}

export function MoneyFlow({ data: d, children }) {
  const { workspace: w } = useApp();
  const [tab, setTab] = useRemembered('money-flow', 'flow');
  const [paused, pause] = useRemembered('pause-flow', false);
  const [picked, highlight] = useState(null);
  if (!d.flow) return children;
  const show = tab === 'flow';
  const negative = amount(d.summary.left) < 0n;
  return html`<div role="region" aria-label="Money flow" class=${show ? 'wire-hero' : 'wire-figures'} data-paused=${String(!!paused)}>
    <div class="wire-heading"><h2><${Icon} name="split" size=${16}/>Money flow</h2>
      <div class="wire-actions">
        ${show && html`<button type="button" class="motion-control" aria-label=${paused ? 'Animate flow' : 'Pause flow'} data-tip=${paused ? 'Play animation' : 'Pause animation'} onClick=${() => pause(!paused)}>
          <${Icon} name=${paused ? 'play' : 'pause'} size=${13}/></button>`}
        <div class="wire-tabs">${[['flow','Flow'],['figures','Figures']].map(([key, name]) => html`<button type="button" aria-pressed=${key === tab} onClick=${() => {highlight(null);setTab(key);}}>${name}</button>`)}</div>
      </div>
    </div>
    ${show ? html`<div class="wire-grid">
      <section class="flow-balance">
        <h3>${negative ? 'Contribution loss' : 'Contribution'}${d.partial && ' · partial'}</h3>
        <strong class="wire-total">${cash(d.summary.left,d.unit)}</strong>
        <div class="flow-ratio"><span class=${negative ? 'below' : ''}>${pct(d.summary.margin)} margin</span></div>
        <p>${d.partial ? 'Some costs are missing. These figures use the amounts on record.' : 'Sales after recorded costs and payment fees.'}</p>
        <div class="wire-source">${d.partial && html`<a href=${href(w.to('/spend'))}>Check coverage <${Icon} name="right" size=${12}/></a>`}
          ${d.sources.map((s) => html`<span class=${`origin origin-${s}`}>${s}</span>`)}</div>
      </section>
      <${FlowGraphic} data=${d} picked=${picked} highlight=${highlight} />
    </div>` : children}
  </div>`;
}
