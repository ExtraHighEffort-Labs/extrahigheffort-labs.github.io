// A prepaid balance day by day: it falls with use, jumps when money is added, and the dots go on
// to the day it runs out.
import { addDays, diffDays, money, plain, shortDay, shortMoney, weekDay } from '../lib/format.js';
import { html } from '../lib/html.js';
import { Figure, Legend, Lines, pathOf, Plot, steps, thin } from './frame.js';

const DAYS = 90;

/** Whether the balance shows this entry. A new one, or one with the wrong day, is not in the line yet. */
const seen = (e) => !e.fate || e.fate === 'counted';

/** The last reading of every day, and what was added that day. */
function daily({ readings, events, unit, today }) {
  const from = readings.length ? readings[0].at.slice(0, 10) : today;
  const start = diffDays(from, today) > DAYS - 1 ? addDays(today, 1 - DAYS) : from;
  const out = [];
  let last = null;
  let i = 0;
  for (let day = start; day <= today; day = addDays(day, 1)) {
    const read = [];
    while (i < readings.length && readings[i].at.slice(0, 10) <= day) read.push(readings[i++]);
    // A reading stands for every day it was confirmed on.
    if (read.length) last = read.at(-1);
    const known = last && last.until.slice(0, 10) >= day ? last.amount : null;
    const put = events.filter((e) => e.unit === unit && seen(e) && e.at.slice(0, 10) === day && plain(e.amount) !== 0);
    out.push({ day, left: known, low: read.length ? Math.min(...read.map((r) => plain(r.amount))) : null, put });
  }
  return out;
}

/**
 * @param {object} props
 * @param {string} props.unit
 * @param {{ at: string, until: string, amount: string }[]} props.readings  oldest first
 * @param {{ at: string, amount: string, kind: string, unit: string, fate: string|null }[]} props.events   money put in or taken out
 * @param {{ days: number, on: string }|{ reason: string }} props.runway
 * @param {string|null} props.low    the level that counts as running low
 */
export function BalanceChart({ unit, readings, events, runway, low, today, title = 'Balance', controls, height = 200 }) {
  const past = daily({ readings, events, unit, today });
  const now = past.length - 1;
  const left = plain(past[now].left ?? readings.at(-1)?.amount);
  // As far ahead as it lasts, but never more than a third of the picture.
  const reach = runway?.days !== undefined && left > 0 ? Math.min(Math.max(1, Math.ceil(runway.days)), Math.max(7, Math.round(past.length / 2))) : 0;
  const ahead = Array.from({ length: reach }, (_, n) => ({ day: addDays(today, n + 1), future: true, value: Math.max(0, left * (1 - (n + 1) / runway.days)) }));
  const days = [...past, ...ahead];
  const count = days.length;
  const values = days.map((d) => (d.future ? d.value : d.left === null ? null : plain(d.left)));
  const high = Math.max(...values.filter((v) => v !== null), low ? plain(low) : 0, 0);
  const ticks = steps(Math.min(0, ...values.filter((v) => v !== null)), high * 1.04, 3);
  const wide = Math.max(...ticks.map((t) => shortMoney(t, unit).length));
  const xOf = (i, s) => s.left + 6 + ((s.right - s.left - 12) * i) / Math.max(1, count - 1);
  const added = (d) => d.put?.reduce((sum, e) => sum + plain(e.amount), 0) ?? 0;

  const say = (i) => {
    const d = days[i];
    if (d.future) return `${weekDay(d.day)}: about ${shortMoney(d.value, unit)} left`;
    return `${weekDay(d.day)}: ${d.left === null ? 'not read' : `${money(d.left, unit)} left`}${d.put.map((e) => `, ${money(e.amount, unit)} ${plain(e.amount) > 0 ? 'added' : 'taken out'}`).join('')}`;
  };
  const tip = (i) => {
    const d = days[i];
    return html`<strong>${weekDay(d.day)}</strong><dl>${d.future ? html`<dt>Left, about</dt><dd>${shortMoney(d.value, unit)}</dd>` : html`<dt>Left at the end</dt><dd>${d.left === null ? 'not read' : money(d.left, unit)}</dd>`}
      ${d.put?.map((e) => html`<dt>${plain(e.amount) > 0 ? 'Added' : 'Taken out'}</dt><dd>${money(e.amount, unit)}</dd>`)}</dl>`;
  };
  const table = () => html`<table class="table dense"><thead><tr><th scope="col">Day</th><th scope="col" class="n">Left at the end</th><th scope="col" class="n">Added or taken out</th></tr></thead>
    <tbody>${days.map((d) => html`<tr key=${d.day}><th scope="row">${weekDay(d.day)}</th><td class="n">${d.future ? `≈ ${shortMoney(d.value, unit)}` : d.left === null ? 'not read' : money(d.left, unit)}</td><td class="n">${d.put?.map((e) => money(e.amount, unit, { sign: true })).join(', ')}</td></tr>`)}</tbody></table>`;
  const legend = html`<${Legend} items=${[['line', 'Left at the end of the day'], reach > 0 && ['dash', 'At the usual pace'], past.some((d) => d.put.length) && ['put', 'Money added'], low && ['limit', `Low below ${shortMoney(plain(low), unit)}`]]} />`;
  return html`<${Figure} title=${title} controls=${controls} legend=${legend} table=${table}>
    <${Plot} label=${`${title}. ${say(now)}.${reach ? ` At the usual pace it lasts until ${shortDay(runway.on.slice(0, 10))}.` : ''}`} count=${count} start=${now} say=${say} tip=${tip} height=${height} axis=${Math.max(34, wide * 6.6 + 10)} xOf=${xOf}>${(s) => {
      const y = (v) => s.bottom - ((v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (s.bottom - s.top);
      const point = (i) => (values[i] === null ? null : [xOf(i, s), y(values[i])]);
      const known = past.map((_, i) => point(i));
      const end = known[now];
      return html`
        <${Lines} size=${s} ticks=${ticks} y=${y} unit=${unit} />
        ${thin(count, s.right - s.left, 58).map((i) => html`<text key=${i} class="when" x=${xOf(i, s)} y=${s.height - 5} text-anchor=${i === 0 ? 'start' : 'middle'}>${shortDay(days[i].day)}</text>`)}
        ${low && html`<line class="line-limit" x1=${s.left} x2=${s.right} y1=${Math.round(y(plain(low))) + 0.5} y2=${Math.round(y(plain(low))) + 0.5} />`}
        ${s.at !== null && html`<line class="cross" x1=${xOf(s.at, s)} x2=${xOf(s.at, s)} y1=${s.top} y2=${s.bottom} />`}
        ${end && reach > 0 && html`<path class="line-dash" d=${pathOf([end, ...ahead.map((_, n) => point(now + 1 + n))])} />`}
        <path class="line-main" d=${pathOf(known)} />
        ${past.map((d, i) => added(d) > 0 && values[i] !== null && html`<circle key=${d.day} class="dot-put" cx=${xOf(i, s)} cy=${y(values[i])} r="3" />`)}
        ${end && html`<circle class="dot-now" cx=${end[0]} cy=${end[1]} r="4.5" />`}
        ${s.at !== null && s.at !== now && values[s.at] !== null && html`<circle class="dot-at" cx=${xOf(s.at, s)} cy=${y(values[s.at])} r="3.5" />`}`;
    }}</${Plot}>
  </${Figure}>`;
}
