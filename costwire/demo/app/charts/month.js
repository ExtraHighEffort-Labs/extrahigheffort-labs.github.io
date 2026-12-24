// The wire: what the month has cost so far, day by day, and where it is heading. The line ends in
// a dot at today, like the one in the logo.
import { add, isZero, money, plain, rough, shortDay, shortMoney, weekDay } from '../lib/format.js';
import { html } from '../lib/html.js';
import { Figure, Legend, Lines, pathOf, Plot, steps, thin, UNKNOWN, unknownOf } from './frame.js';

/**
 * Running totals of a series: what is known, then what is expected on top of it. As long as nothing
 * was found and there are days nobody could read, a total is unknown. What credits paid for was found.
 */
export function running(points, today) {
  let sum = 0n;
  let ahead = 0n;
  let [unread, some, more] = [false, false, false];
  return points.map((p) => {
    const future = p.day > today;
    const nothing = isZero(p.net) && isZero(p.gross);
    if (!future) sum = add(sum, p.net);
    unread ||= !future && Boolean(unknownOf(p));
    some ||= !nothing;
    more ||= !isZero(p.expectedNet);
    ahead = add(ahead, p.net, p.expectedNet);
    return { day: p.day, future, gap: p.gap, early: p.early, net: future ? null : sum, unknown: unread && !some && !(future && more), nothing, ahead: p.day >= today ? ahead : null, added: future ? p.expectedNet : p.net };
  });
}

/**
 * @param {object} props
 * @param {{ unit: string, points: object[] }} props.series
 * @param {{ points: object[] }|null} [props.before]   the month before, drawn thin behind it
 * @param {string} props.today
 * @param {string} [props.limit]    a budget for all of it, as a line across
 * @param {string} [props.nowName]  what the line is, when it is not this month
 */
export function MonthChart({ series, before, today, limit = null, limitName = 'Budget', beforeName, nowName = 'This month', title, note, controls, old, height = 210 }) {
  const { unit } = series;
  const days = running(series.points, today);
  const last = before ? running(before.points, '9999-12-31') : null;
  const now = days.findLastIndex((d) => !d.future);
  const heads = days.map((d) => d.net ?? d.ahead);
  const high = Math.max(...heads.map(plain), ...(last ?? []).map((d) => plain(d.net)), limit ? plain(limit) : 0);
  const low = Math.min(0, ...heads.map(plain));
  const ticks = steps(low, high * 1.02);
  const count = days.length;
  const xOf = (i, s) => s.left + 6 + ((s.right - s.left - 12) * i) / Math.max(1, count - 1);
  const wide = Math.max(...ticks.map((t) => shortMoney(t, unit).length));
  const heading = days.at(-1).ahead;
  const growing = heading !== null && days.at(-1).future;
  const short = days[0].day.slice(0, 7) === days.at(-1).day.slice(0, 7); // one month: the number of the day is enough

  const soFar = (d) => (d.unknown ? 'unknown' : money(d.net, unit));
  const byThen = (d) => (d.unknown ? 'unknown' : `about ${money(d.ahead, unit)}`);
  // Today has only begun: nothing until now is not nothing.
  const thatDay = (d) => (growing && d.day === today && d.nothing ? 'nothing yet' : unknownOf(d) && d.nothing ? 'unknown' : money(d.added, unit));
  // The month before up to the same day, never all of it.
  const by = (i) => `By ${shortDay(last[i].day)}`;
  const say = (i) => {
    const d = days[i];
    const then = last?.[i] ? `. ${by(i)}: ${soFar(last[i])}` : '';
    return d.future ? `${weekDay(d.day)}: ${byThen(d)} by then${then}` : `${weekDay(d.day)}: ${soFar(d)} so far, ${thatDay(d)} on that day${unknownOf(d) ? `, ${UNKNOWN[unknownOf(d)].toLowerCase()}` : ''}${then}`;
  };
  const tip = (i) => {
    const d = days[i];
    return html`<strong>${weekDay(d.day)}</strong>
      <dl>${d.future ? html`<dt>By then</dt><dd>${byThen(d)}</dd>` : html`<dt>So far</dt><dd>${soFar(d)}</dd>`}
        <dt>That day</dt><dd>${!d.future ? thatDay(d) : d.unknown ? 'unknown' : `about ${money(d.added, unit)}`}</dd>
        ${last?.[i] && html`<dt class="quiet">${by(i)}</dt><dd class="quiet">${soFar(last[i])}</dd>`}</dl>
      ${unknownOf(d) && html`<p class=${d.gap ? 'warn' : 'quiet'}>${UNKNOWN[unknownOf(d)]}</p>`}`;
  };
  const table = () => html`<table class="table dense"><thead><tr><th scope="col">Day</th><th scope="col" class="n">That day</th><th scope="col" class="n">So far</th>${last && html`<th scope="col" class="n">${beforeName} so far</th>`}</tr></thead>
    <tbody>${days.map((d, i) => html`<tr key=${d.day}><th scope="row">${weekDay(d.day)}${unknownOf(d) && html` <span class=${d.gap ? 'warn' : 'quiet'}>${d.gap ? 'incomplete' : 'at least'}</span>`}</th><td class="n">${!d.future ? thatDay(d) : d.unknown ? 'unknown' : rough(d.added, unit)}</td><td class="n">${d.future && !d.unknown ? rough(d.ahead, unit) : soFar(d)}</td>${last && html`<td class="n quiet">${last[i] && soFar(last[i])}</td>`}</tr>`)}</tbody></table>`;

  const legend = html`<${Legend} items=${[
    ['line', nowName], growing && ['dash', 'Expected'], last && ['thin', beforeName], limit && ['limit', `${limitName}, ${shortMoney(plain(limit), unit)}`], ...['gap', 'early'].map((kind) => days.some((d) => unknownOf(d) === kind) && [kind, UNKNOWN[kind]]),
  ]} />`;
  return html`<${Figure} title=${title} note=${note} controls=${controls} legend=${legend} table=${table} old=${old}>
    <${Plot} label=${`${title}. ${say(now)}.${growing ? ` By ${shortDay(days.at(-1).day)}, ${byThen(days.at(-1))}.` : ''}`} count=${count} start=${now} say=${say} tip=${tip} height=${height} axis=${Math.max(34, wide * 6.6 + 10)} xOf=${xOf}>${(s) => {
      const y = (v) => s.bottom - ((v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (s.bottom - s.top);
      const known = days.map((d, i) => (d.net === null ? null : [xOf(i, s), y(plain(d.net))]));
      const ahead = days.map((d, i) => (i < now || d.ahead === null ? null : [xOf(i, s), y(i === now ? plain(d.net) : plain(d.ahead))]));
      const half = (s.right - s.left) / count / 2;
      const [dotX, dotY] = known[now] ?? [s.left, s.bottom];
      return html`
        <${Lines} size=${s} ticks=${ticks} y=${y} unit=${unit} />
        ${days.map((d, i) => unknownOf(d) && html`<rect key=${d.day} class=${unknownOf(d)} x=${xOf(i, s) - half} width=${half * 2} y=${s.bottom - 3} height="3" />`)}
        ${thin(count, s.right - s.left, short ? 46 : 58).map((i) => html`<text key=${i} class="when" x=${xOf(i, s)} y=${s.height - 5} text-anchor=${i === 0 ? 'start' : 'middle'}>${i === 0 || !short ? shortDay(days[i].day) : Number(days[i].day.slice(8))}</text>`)}
        ${last && html`<path class="line-thin" d=${pathOf(last.slice(0, count).map((d, i) => [xOf(i, s), y(plain(d.net))]))} />`}
        ${limit && html`<line class="line-limit" x1=${s.left} x2=${s.right} y1=${Math.round(y(plain(limit))) + 0.5} y2=${Math.round(y(plain(limit))) + 0.5} />`}
        ${s.at !== null && html`<line class="cross" x1=${xOf(s.at, s)} x2=${xOf(s.at, s)} y1=${s.top} y2=${s.bottom} />`}
        <path class="line-dash" d=${pathOf(ahead)} />
        <path class="line-main" d=${pathOf(known)} />
        ${growing && html`<circle class="dot-open" cx=${ahead.at(-1)[0]} cy=${ahead.at(-1)[1]} r="3.5" />`}
        <circle class="dot-now" cx=${dotX} cy=${dotY} r="4.5" />
        ${s.at !== null && s.at !== now && html`<circle class="dot-at" cx=${xOf(s.at, s)} cy=${y(plain(heads[s.at]))} r="3.5" />`}`;
    }}</${Plot}>
  </${Figure}>`;
}
