// Things worth knowing without looking for them.
//
// Each rule below reads the same figures the pages show and returns findings. A finding has a
// key that stays the same for as long as the situation lasts, which is what keeps one problem
// from becoming ten messages: it is stored once, updated while it lasts, and closed by itself
// when it is over. Dismissing one hides it until it gets worse. Nothing is ever sent anywhere.

import { abs, fromParts, parseAmount, partsSql, toDecimal } from '../engine/money.mjs';
import { addDays, dayOf, diffDays, minDay, monthEnd, monthStart } from '../engine/days.mjs';
import { dayState, isSolid } from '../engine/coverage.mjs';
import { movedUp, SENSITIVITY, standsOut, wokeUp } from '../engine/anomaly.mjs';
import { formatAmount, isMoney } from '../engine/units.mjs';
import { at, groupBy } from '../engine/figures.mjs';
import { providerName } from '../providers/index.mjs';
import { openQuestions } from './accounts.mjs';
import { listBudgets } from './budgets.mjs';
import { listCredits } from './credits.mjs';
import { upcoming } from './expenses.mjs';
import { notFound, UserError } from './errors.mjs';
import { longDay, readView } from './query.mjs';
import { balancesOf, isHushed, lowLevel, NOT_SAID, quotasOf, syncStates } from './remaining.mjs';
import { ALERT_KINDS, readSettings } from './settings.mjs';

const HOUR = 3_600_000;
const RANK = { critical: 0, warning: 1, info: 2 };
const KEEP_HISTORY_DAYS = 180;

const money = (label, amount, unit) => ({ label, amount: toDecimal(amount), unit });
const fact = (label, text) => ({ label, text: String(text) });
const say = formatAmount;
/** An average. Half a credit or half an email a day says nothing. */
const usual = (amount, unit) => (isMoney(unit) || amount % 1_000_000_000n === 0n ? say(amount, unit) : `about ${say(amount, unit, { places: amount < 10_000_000_000n ? 1 : 0 })}`);
const plural = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
export const daysText = (days) => (days < 1 ? 'less than a day' : days < 2 ? 'about a day' : `about ${Math.floor(days)} days`);

/** Everything the rules look at, read once. */
export function situation(app) {
  const now = app.now();
  const today = dayOf(now);
  const settings = readSettings(app);
  const book = app.book({ from: monthStart(today), to: monthEnd(today), now, ...readView(app, {}), currency: null });
  const live = [...book.accounts.values()].filter((a) => a.live);
  return { app, store: app.store, now, today, settings, book, live, sync: syncStates(app) };
}

const nameOf = (book, id) => (id === null ? 'Unassigned spend' : book.projects.get(id).name);

// ---- Rules -----------------------------------------------------------------------------------

// Time already gone by since something was read counts too.
const daysLeft = (s, { days }, readAt) => (days === undefined ? null : Math.max(0, days - (s.now - Date.parse(readAt)) / (24 * HOUR)));

function balances(s) {
  const out = [];
  for (const { account: a, reading: r, current, pays, after, pace: rate, runway: left, usedLately } of balancesOf(s, s.live)) {
    if (r.balance === null || !current) continue;
    // Where the rest is billed, an empty balance is no emergency, and most accounts never had one.
    const billed = after === 'billed';
    const level = billed ? a.low_balance ?? null : lowLevel(a, r.unit);
    const low = level !== null && r.balance < level && (a.low_balance != null || usedLately);
    const empty = r.balance <= 0n && usedLately && !billed;
    const days = daysLeft(s, left, r.until);
    const soon = days !== null && days < s.settings.alerts.runwayDays && r.balance > 0n;
    if (!low && !empty && !soon) continue;
    const perDay = rate.days && !pays ? rate.total / BigInt(rate.days) : null;
    const of = billed ? `The credit of ${a.name}` : a.name;
    out.push({
      kind: 'balance', key: `balance:${a.uid}:${r.unit}`, scope: { account: a.uid, provider: a.provider },
      severity: billed ? 'info' : empty || (days !== null && days < 2) ? 'critical' : 'warning',
      title: empty ? `${a.name} is out of money` : soon ? `${of} runs out in ${daysText(days)}` : `${of} is running low`,
      detail: empty ? `The balance is ${say(r.balance, r.unit)}. Requests are likely to fail until money is added.${pays ? ` It pays for ${pays}.` : ''}`
        : `${say(r.balance, r.unit)} is left${perDay ? `, and it uses ${say(perDay, r.unit)} a day` : ''}${low && level !== null ? `. The warning level is ${say(level, r.unit)}` : ''}.${billed ? ` After that, ${providerName(a.provider)} bills what you use.` : ''}${pays ? ` It pays for ${pays}.` : ''}`,
      evidence: [money('Balance', r.balance, r.unit), ...(perDay ? [money(`Usual day (last ${plural(rate.days, 'full day')})`, perDay, r.unit)] : []), fact('Read', r.until)],
      action: { text: billed ? 'Check that your budget still fits once it is gone.' : `Add money at ${providerName(a.provider)}, or change the warning level.`, go: `accounts/${a.uid}` },
    });
  }
  return out;
}

const count = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

function quotas(s) {
  const { quotaPercent, runwayDays } = s.settings.alerts;
  const wallets = new Set(balancesOf(s, s.live).map((b) => b.account.id));
  const out = [];
  for (const { account: a, quota: q, part, left, readAt, pace: rate, runway: ends, early } of quotasOf(s, s.live)) {
    const inMoney = isMoney(q.unit);
    // A limit that stops nothing is news once it is passed. Money that is billed from there on
    // already shows as spend.
    if (q.after && q.after !== 'stops' && (part < 1 || (q.after === 'billed' && inMoney))) continue;
    const days = early && part < 1 ? daysLeft(s, ends, readAt) : null;
    const soon = days !== null && days < runwayDays;
    // A warning level is for the balance. An account without one uses it for its allowance.
    const low = a.low_balance != null && !wallets.has(a.id) && left < a.low_balance;
    if (part * 100 < quotaPercent && !soon && !low) continue;
    const text = (n) => (inMoney ? say(parseAmount(n, { sum: true }), q.unit) : count(n));
    const counted = inMoney ? '' : ` ${q.unit}`;
    const perDay = rate.days && rate.total > 0n ? rate.total / BigInt(rate.days) : null;
    const who = q.covers ? `${q.covers[0].toUpperCase()}${q.covers.slice(1)} at ${a.name}` : a.name;
    const gone = part < 1 ? null : { billed: `${who} has used what its plan includes`, notice: `${who} has passed the amount you set` }[q.after] ?? (inMoney ? `${who} has reached its limit` : `${who} has used up its allowance`);
    const then = part < 1 ? '' : { billed: ` ${providerName(a.provider)} bills what goes beyond.`, notice: ` ${providerName(a.provider)} keeps going and bills it.`, stops: ` Past this, ${providerName(a.provider)} stops the service.` }[q.after] ?? '';
    out.push({
      kind: 'quota', key: `quota:${a.uid}:${q.id}`, scope: { account: a.uid, provider: a.provider },
      severity: q.after === 'billed' ? 'info' : part >= 1 && q.after === 'stops' ? 'critical' : 'warning',
      title: gone ?? (soon ? (inMoney ? `${who} reaches its limit in ${daysText(days)}` : `${who} runs out of ${q.unit} in ${daysText(days)}`)
        : inMoney ? `${who} is at ${Math.floor(part * 100)}% of its limit` : `${who} has used ${Math.floor(part * 100)}% of its allowance`),
      detail: `${q.label}: ${text(q.used)} of ${text(q.limit)}${counted}${q.period ? ` per ${q.period}` : ''}.${perDay ? ` It uses ${usual(perDay, q.unit)} a day.` : ''}${q.resetsAt ? ` It starts again on ${longDay(q.resetsAt.slice(0, 10))}.` : ''}${then}`,
      evidence: [fact('Used', `${text(q.used)}${counted}`), fact('Allowed', `${text(q.limit)}${counted}`), ...(perDay ? [money(`Usual day (last ${plural(rate.days, 'full day')})`, perDay, q.unit)] : []), ...(q.resetsAt ? [fact('Starts again', q.resetsAt)] : [])],
      action: { text: `See the plan at ${providerName(a.provider)}.`, go: `accounts/${a.uid}` },
    });
  }
  return out;
}

function budgets({ app, today }) {
  const out = [];
  for (const b of listBudgets(app)) {
    if (!['over', 'projected', 'warning'].includes(b.state)) continue;
    // Two days into a month a forecast says little. It speaks up once some of the period has gone by.
    const gone = diffDays(b.window.from, today);
    const early = b.state === 'projected' && gone < 3 && b.over * 4n < b.amount;
    if (early) continue;
    const until = longDay(b.window.to);
    out.push({
      kind: 'budget', key: `budget:${b.uid}:${b.window.from}`, scope: { budget: b.uid, ...(b.scope === 'project' ? { project: b.target.key } : b.scope === 'account' ? { account: b.target.key } : {}) },
      severity: b.state === 'over' ? 'critical' : b.state === 'projected' ? 'warning' : 'info',
      title: b.state === 'over' ? `${b.name} is over budget` : b.state === 'projected' ? `${b.name} is on course to go over budget` : `${b.name} has used ${Math.floor(b.used)}% of its budget`,
      detail: b.state === 'over' ? `${say(b.spent, b.unit)} spent of ${say(b.amount, b.unit)}, ${b.window.daysLeft ? `with ${plural(b.window.daysLeft, 'day')} to go` : 'on its last day'}.`
        : b.state === 'projected' ? `${say(b.forecast, b.unit)} expected by ${until}, ${say(b.over, b.unit)} more than the budget. ${b.window.daysLeft ? `${say(b.sustainable, b.unit)} a day would stay inside it; it is ${say(b.pace, b.unit)} now.` : `Only ${say(b.available, b.unit)} more would stay inside it.`}`
          : b.unconverted.length ? `${say(b.spent, b.unit)} of ${say(b.amount, b.unit)} is used, without what has no exchange rate.` : `${say(b.remaining, b.unit)} is left until ${until}.`,
      evidence: [
        money('Budget', b.amount, b.unit), money('Spent', b.spent, b.unit), ...b.unconverted.map((r) => money('Not counted, no exchange rate', r.net, r.unit)), money('Expected', b.forecast, b.unit),
        b.window.daysLeft ? money('Possible per day', b.sustainable, b.unit) : money('Possible until it ends', b.available, b.unit),
      ],
      action: { text: 'Look at what costs most, or change the budget.', go: `budgets/${b.uid}` },
    });
  }
  return out;
}

const KEY_PROBLEMS = new Set(['auth', 'permission', 'no_key']);

function syncs(s) {
  const out = [];
  for (const a of s.live) {
    const sync = s.sync.get(a.id);
    if (!sync?.error || a.status !== 'active') continue;
    const good = sync.last_good_at ? Date.parse(sync.last_good_at) : null;
    const hours = good === null ? Infinity : (s.now.getTime() + s.app.clockOff - good) / HOUR;
    const key = KEY_PROBLEMS.has(sync.error_kind);
    // A provider that is down for an hour comes back by itself.
    if (!key && hours < s.settings.staleAfterHours) continue;
    out.push({
      kind: 'sync', key: `sync:${a.uid}`, scope: { account: a.uid, provider: a.provider }, severity: key || hours > 72 ? 'warning' : 'info',
      title: key ? `${a.name} refuses its key` : `${a.name} cannot be read`,
      detail: `${sync.error}${/[.!?]$/.test(sync.error) ? '' : '.'}${good === null ? '' : ` Figures are from ${longDay(dayOf(new Date(good)))}.`}`,
      evidence: [fact('Last read', sync.last_good_at ?? 'never'), fact('Last try', sync.last_attempt_at ?? 'never')],
      action: { text: key ? 'Replace the key.' : 'It is tried again on every sync. Check the provider’s status page if this lasts.', go: `accounts/${a.uid}` },
    });
  }
  return out;
}

// How many days back something unusual is looked for: five weeks.
const WEEKS = 35;

/** Fully known days of an account in that time, newest first. */
export const knownDays = (s, a) => {
  const out = [];
  for (let i = 1; i <= WEEKS; i++) {
    const day = addDays(s.today, -i);
    if (isSolid(dayState(a.records.get(day), day, { today: s.today, since: a.since, settleHours: a.settleHours }).state)) out.push(day);
  }
  return out;
};

function quiet(s) {
  const out = [];
  const { quiet: wait } = SENSITIVITY[s.settings.alerts.sensitivity];
  const byAccount = Map.groupBy(s.book.lately.filter((c) => c.amount > 0n && c.kind !== 'tax'), (c) => c.account);
  for (const a of s.live) {
    if (s.sync.get(a.id)?.error) continue;
    const active = new Set((byAccount.get(a.id) ?? []).map((c) => c.day));
    const days = knownDays(s, a);
    let silent = 0;
    while (silent < days.length && !active.has(days[silent])) silent++;
    const before = days.slice(silent);
    if (silent < wait || before.length < 14 || active.has(s.today)) continue;
    // Only accounts that had something nearly every day: for the others silence is normal.
    if (before.filter((d) => active.has(d)).length < before.length * 0.9) continue;
    out.push({
      kind: 'quiet', key: `quiet:${a.uid}:${before[0]}`, scope: { account: a.uid, provider: a.provider }, severity: 'info',
      title: `${a.name} went quiet`,
      detail: `Nothing new for ${plural(silent, 'day')}. Before that it had usage almost every day.`,
      evidence: [fact('Last usage', longDay(before[0])), fact('Days with usage before', `${before.filter((d) => active.has(d)).length} of ${before.length}`)],
      action: { text: 'If the app still runs, check that it uses this account and that the key can see its usage.', go: `accounts/${a.uid}` },
    });
  }
  return out;
}

/** Usage per project, unit and day over five weeks, before credits, and which days are known for all its accounts. */
export function patterns(s) {
  const known = new Map(s.live.map((a) => [a.id, new Set(knownDays(s, a))]));
  const from = addDays(s.today, -WEEKS); // of an account that could not be read for long, the book has older ones too
  const recent = s.book.lately.filter((c) => isMoney(c.unit) && c.kind === 'usage' && c.day >= from);
  const totals = new Map();
  const subjects = new Map();
  for (const c of recent) {
    if (c.day < s.today) totals.set(c.unit, (totals.get(c.unit) ?? 0n) + c.amount);
    const key = `${c.project}\n${c.unit}`;
    if (!subjects.has(key)) subjects.set(key, { project: c.project, unit: c.unit, days: new Map(), accounts: new Set(), cells: [] });
    const subject = subjects.get(key);
    subject.days.set(c.day, (subject.days.get(c.day) ?? 0n) + c.amount);
    subject.accounts.add(c.account);
    subject.cells.push(c);
  }
  const firstSeen = new Map(s.store.all('SELECT id, first_seen FROM sources').map((r) => [r.id, r.first_seen]));
  const monthAgo = new Date(s.now - 28 * 24 * HOUR).toISOString();
  return [...subjects.values()].map((x) => {
    const days = [];
    for (let i = 1; i <= WEEKS; i++) {
      const day = addDays(s.today, -i);
      if ([...x.accounts].every((a) => known.get(a)?.has(day) ?? true)) days.push(day);
    }
    // Something new is expected to start at nothing. Something known for weeks is not.
    const old = x.cells.every((c) => firstSeen.get(c.source) <= monthAgo);
    return { ...x, old, known: days, total: totals.get(x.unit) ?? 0n, of: (day) => x.days.get(day) ?? 0n };
  });
}

/** What is unusual shows in the usage itself, whoever pays for it. Whoever has credits is told so. */
const gross = (s) => (s.book.credits.length ? ', before credits' : '');

const scopeOfProject = (book, id) => (id === null ? { project: 'none' } : { project: book.projects.get(id).uid });

/** A day of a project next to the four weeks before it: how far it stands out and what it was compared with, or null. */
export function unusualDay(s, x, day) {
  const compared = x.known.filter((d) => d < day && d >= addDays(day, -28));
  const amount = x.of(day);
  const hit = standsOut(amount, compared.map(x.of), { total: x.total, unit: x.unit, sensitivity: s.settings.alerts.sensitivity });
  // A day that was not read in full cost at least this much, and that is already too much.
  return hit && { ...x, day, amount, compared, least: day < s.today && !x.known.includes(day), ...hit };
}

/** The unusual days of the last week, one alert each. When it is more than three projects on a day, they are one alert together. */
export function unusualDays(s, list) {
  const found = list.flatMap((x) => Array.from({ length: 8 }, (_, i) => unusualDay(s, x, addDays(s.today, -i))).filter(Boolean));
  return [...Map.groupBy(found, (f) => f.day)].flatMap(([day, all]) => {
    const most = all.sort((a, b) => (b.extra > a.extra ? 1 : -1));
    return most.length > 3 ? [{ key: `spike:many:${day}`, day, most }] : most.map((f) => ({ key: `spike:${f.project ?? 'none'}:${f.unit}:${day}`, day, most: [f] }));
  });
}

function spikes(s, list) {
  const out = [];
  for (const { key, day, most } of unusualDays(s, list)) {
    if (most.length > 1) {
      out.push({
        kind: 'spike', key, scope: {}, severity: 'info', title: `${most.length} projects used more than usual on ${longDay(day)}`,
        detail: `${most.slice(0, 3).map((f) => nameOf(s.book, f.project)).join(', ')} and others.`,
        evidence: most.slice(0, 5).map((f) => money(nameOf(s.book, f.project), f.amount, f.unit)), action: { text: 'See what they have in common.', go: `spend?from=${day}&to=${day}&group=account` },
      });
      continue;
    }
    for (const f of most) {
      const items = [...groupBy(f.cells.filter((c) => c.day === day), (c) => c.account)].map(([id, t]) => [id, t.unit(f.unit).gross]).sort((a, b) => (b[1] > a[1] ? 1 : -1));
      out.push({
        kind: 'spike', key, scope: scopeOfProject(s.book, f.project), severity: f.extra * 4n > f.total ? 'warning' : 'info', // a quarter of what four weeks cost
        title: `${nameOf(s.book, f.project)} used ${f.least ? 'at least ' : ''}${say(f.amount, f.unit)} on ${longDay(day)}${day === s.today ? ' so far' : ''}`,
        detail: `A usual day${f.sometimes ? ' it is used on' : ''} is ${say(f.usual, f.unit)}${gross(s)}. That is ${say(f.extra, f.unit)} more${items.length ? `, mostly from ${s.book.accounts.get(items[0][0]).name}` : ''}.`,
        evidence: [money(longDay(day), f.amount, f.unit), money('Usual day', f.usual, f.unit), ...items.slice(0, 3).map(([id, amount]) => money(s.book.accounts.get(id).name, amount, f.unit))],
        action: { text: 'See what was used that day.', go: `spend?from=${day}&to=${day}&group=item&project=${f.project === null ? 'none' : s.book.projects.get(f.project).uid}` },
      });
    }
  }
  return out;
}

/** The projects that cost more than they did, one alert each: `woke` when they had cost nothing, `hit` when it is a higher level. */
export function higherLevels(s, list) {
  return list.flatMap((x) => {
    const recent = x.known.slice(0, 7);
    const before = x.known.slice(7, 35);
    const context = { unit: x.unit, sensitivity: s.settings.alerts.sensitivity };
    const name = `${x.project ?? 'none'}:${x.unit}`;
    const woke = x.old ? wokeUp([s.today, ...recent].map(x.of), before.map(x.of), context) : null;
    if (woke) return [{ key: `woke:${name}`, x, woke, hit: null, recent: [s.today, ...recent], compared: before }];
    // The days before something new began are no cheap days to compare with.
    const began = x.old ? null : x.known.filter((d) => x.of(d) > 0n).at(-1);
    const compared = before.filter((d) => !began || d >= began);
    const hit = movedUp(recent.map(x.of), compared.map(x.of), context);
    return hit ? [{ key: `step:${name}`, x, woke: null, hit, recent, compared }] : [];
  });
}

function steps(s, list) {
  const out = [];
  for (const { key, x, woke, hit, compared } of higherLevels(s, list)) {
    const link = `project=${x.project === null ? 'none' : s.book.projects.get(x.project).uid}`;
    if (woke) {
      out.push({
        kind: 'step', key, scope: scopeOfProject(s.book, x.project), severity: 'warning',
        title: `${nameOf(s.book, x.project)} started costing money again`,
        detail: `${say(woke.total, x.unit)} on ${plural(woke.days, 'day')}${gross(s)}, after four weeks without any.`,
        evidence: [money('In the last days', woke.total, x.unit), fact('Weeks without spend before', 4)],
        action: { text: 'If you did not start it, replace the key: someone else may be using it.', go: `spend?period=30d&group=source&${link}` },
      });
      continue;
    }
    out.push({
      kind: 'step', key, scope: scopeOfProject(s.book, x.project), severity: 'warning',
      title: `${nameOf(s.book, x.project)} costs more than it did`,
      detail: `${say(hit.perDay, x.unit)} a day this past week, up from ${say(hit.usual, x.unit)}${gross(s)}. At this level it adds ${say(hit.perMonth, x.unit)} a month.`,
      evidence: [money('Per day, last 7 full days', hit.perDay, x.unit), money(`Per day, the ${compared.length} days before`, hit.usual, x.unit)],
      action: { text: 'Compare the two periods.', go: `spend?period=30d&group=item&${link}` },
    });
  }
  return out;
}

function development({ book, today }) {
  const out = [];
  for (const [project, cells] of Map.groupBy(book.cells.filter((c) => c.project !== null && isMoney(c.unit)), (c) => c.project)) {
    const by = groupBy(cells, (c) => (c.environment === 'staging' ? 'development' : c.environment ?? undefined));
    for (const [unit, dev] of by.get('development')?.units ?? []) {
      const live = by.get('production')?.units.get(unit);
      if (!live || live.net <= 0n || dev.net <= live.net || dev.net < 5_000_000_000n) continue;
      const p = book.projects.get(project);
      out.push({
        kind: 'development', key: `development:${p.uid}:${unit}:${monthStart(today)}`, scope: { project: p.uid }, severity: 'info',
        title: `${p.name} spends more on development than on production`,
        detail: `${say(dev.net, unit)} for development and staging this month, ${say(live.net, unit)} for production.`,
        evidence: [money('Development and staging', dev.net, unit), money('Production', live.net, unit)],
        action: { text: 'Look for test jobs that run too often, or a model that is larger than a test needs.', go: `projects/${p.uid}` },
      });
    }
  }
  return out;
}

const HOURS_PER_MONTH = 730n;

function idle(s) {
  const out = [];
  for (const a of s.live) {
    for (const r of s.sync.get(a.id)?.state.resources ?? []) {
      if (r.state !== 'stopped' || !r.perHour) continue;
      let perHour;
      try {
        perHour = BigInt(Math.round(Number(r.perHour) * 1e9));
      } catch {
        continue;
      }
      const perMonth = perHour * HOURS_PER_MONTH;
      const unit = r.unit ?? 'USD';
      if (perMonth < 1_000_000_000n) continue;
      out.push({
        kind: 'idle', key: `idle:${a.uid}:${r.id}`, scope: { account: a.uid, provider: a.provider }, severity: perMonth >= 10_000_000_000n ? 'warning' : 'info',
        title: `${r.name || r.kind} is stopped but still costs money`,
        detail: `This ${r.kind} at ${a.name} costs ${say(perMonth, unit)} a month while it is not running.`,
        evidence: [money('Per hour', perHour, unit), fact('Resource', r.id)],
        action: { text: `Delete it at ${providerName(a.provider)} if it is no longer needed.`, go: `accounts/${a.uid}` },
      });
    }
  }
  return out;
}

function renewals({ app, settings, today }) {
  const out = [];
  for (const u of upcoming(app, { days: settings.alerts.renewalDays })) {
    if (u.day === today || !['renews', 'trial_ends'].includes(u.kind)) continue;
    // A monthly charge is no news. Yearly and quarterly ones are easy to forget.
    if (u.kind === 'renews' && !['year', 'quarter'].includes(u.period)) continue;
    const left = diffDays(today, u.day);
    const when = left === 1 ? 'tomorrow' : `in ${left} days`;
    out.push({
      kind: 'renewal', key: `renewal:${u.expense}:${u.day}`, scope: { expense: u.expense }, severity: u.kind === 'trial_ends' ? 'warning' : 'info',
      title: u.kind === 'trial_ends' ? `The ${u.name} trial ends ${when}` : `${u.name} renews ${when}`,
      detail: `${say(u.amount, u.unit)} is due on ${longDay(u.day)}. ${u.cadence}.`,
      evidence: [money('Due', u.amount, u.unit), fact('On', longDay(u.day))],
      action: { text: 'Cancel before then if it is no longer needed.', go: `costs/${u.expense}` },
    });
  }
  return out;
}

function credits({ app, today }) {
  const out = [];
  for (const c of listCredits(app)) {
    if (c.state !== 'active' || !c.endsOn || diffDays(today, c.endsOn) > 14) continue;
    const isLeft = !c.period && c.left > 0n;
    // What it will come to by then is the forecast, so the warning cannot say anything else.
    const lost = isLeft ? c.amount - (c.expectedUse ?? c.used) : 0n;
    out.push({
      kind: 'credit', key: `credit:${c.uid}:${c.endsOn}`, scope: { credit: c.uid }, severity: lost * 4n > c.amount ? 'warning' : 'info',
      title: `${c.name} ends on ${longDay(c.endsOn)}`,
      detail: lost > 0n ? `${say(c.left, c.unit)} of ${say(c.amount, c.unit)} is left. If nothing changes, about ${say(lost, c.unit)} will still be there and is lost.`
        : isLeft ? `${say(c.left, c.unit)} of ${say(c.amount, c.unit)} is left. If nothing changes, it is used up by then.`
          : c.period ? `From the next day on, ${c.targetName} costs up to ${say(c.amount, c.unit)} more ${c.cadence.toLowerCase()}.` : 'It is used up.',
      evidence: [money('Credit', c.amount, c.unit), money('Used', c.used, c.unit), ...(isLeft && c.expectedUse !== null ? [money(`Expected by ${longDay(c.endsOn)}`, c.expectedUse, c.unit)] : [])],
      action: { text: lost > 0n ? 'Use it first, or check if it can be extended.' : 'Check that your budget still fits.', go: `credits/${c.uid}` },
    });
  }
  return out;
}

function revisions(s) {
  const since = new Date(s.now - 7 * 24 * HOUR).toISOString();
  // A day can change more than once. What counts is what it came to first and what it comes to now.
  const bills = new Map();
  for (const r of s.store.all(`SELECT account_id, unit, day, seen_at, ${partsSql('before', 'b')}, ${partsSql('after', 'a')} FROM revisions WHERE seen_at >= ? ORDER BY id`, since)) {
    const bill = at(bills, `${r.account_id}\n${r.unit}`, () => ({ account: s.book.accounts.get(r.account_id), unit: r.unit, seen: '', days: new Map() }));
    if (r.seen_at > bill.seen) bill.seen = r.seen_at;
    at(bill.days, r.day, () => ({ before: fromParts(r.bwhole, r.bpart) })).now = fromParts(r.awhole, r.apart);
  }
  return [...bills.values()].flatMap(({ account: a, unit, seen, days: all }) => {
    const days = [...all].filter(([, d]) => d.now !== d.before);
    const [before, now] = ['before', 'now'].map((key) => days.reduce((sum, [, d]) => sum + d[key], 0n));
    const size = abs(now - before);
    if (!a || !isMoney(unit) || size < 1_000_000_000n || size * 10n < before) return [];
    return [{
      kind: 'revision', key: `revision:${a.uid}:${unit}:${dayOf(new Date(seen))}`, scope: { account: a.uid, provider: a.provider }, severity: 'info',
      title: `${providerName(a.provider)} changed a bill`,
      detail: `${a.name}: ${plural(days.length, 'finished day')} now ${days.length === 1 ? 'costs' : 'cost'} ${say(size, unit)} ${now > before ? 'more' : 'less'} than before.`,
      evidence: [money('Before', before, unit), money('Now', now, unit), fact('From', longDay(days.map(([day]) => day).reduce(minDay)))],
      action: { text: 'CostWire uses the new figures.', go: `accounts/${a.uid}` },
    }];
  });
}

/** Spend that is counted twice: an account inside another one, or one account under two keys. */
function duplicates(s) {
  const out = [];
  const live = new Map(s.live.map((a) => [a.id, a]));
  // An organization lists its members. A member that is also connected on its own counts twice.
  for (const r of s.store.all('SELECT s.account_id AS whole, a.id AS part, MAX(s.name) AS name FROM sources s JOIN accounts a ON a.identity = s.ref AND a.id <> s.account_id JOIN accounts o ON o.id = s.account_id AND o.provider = a.provider GROUP BY s.account_id, a.id')) {
    const [whole, part] = [live.get(r.whole), live.get(r.part)];
    if (!whole || !part) continue;
    out.push({
      kind: 'duplicate', key: `duplicate:${whole.uid}:${part.uid}`, scope: { account: part.uid, provider: part.provider }, severity: 'warning',
      title: `${part.name} is counted twice`,
      detail: `${whole.name} already includes what ${part.name} spends, and ${part.name} is connected on its own as well.`,
      evidence: r.name ? [fact(`Listed in ${whole.name} as`, r.name)] : [], action: { text: 'Disconnect one of the two. Erase its history as well if that should not count either.', go: `accounts/${part.uid}` },
    });
  }

  // Two accounts whose balances moved in exactly the same way are one account.
  const history = new Map();
  for (const r of s.store.all(`SELECT account_id, unit, ${partsSql('balance')} FROM readings WHERE balance IS NOT NULL AND at >= ? ORDER BY account_id, unit, at`, new Date(s.now - 30 * 24 * HOUR).toISOString())) {
    const key = `${r.account_id}\n${r.unit}`;
    if (!history.has(key)) history.set(key, []);
    const list = history.get(key);
    const amount = String(fromParts(r.whole, r.part));
    if (list.at(-1) !== amount) list.push(amount);
  }
  for (const [i, a] of s.live.entries()) {
    for (const b of s.live.slice(i + 1)) {
      if (a.provider !== b.provider || a.identity_state === 'verified' || b.identity_state === 'verified') continue;
      for (const [key, mine] of history) {
        const [id, unit] = key.split('\n');
        if (Number(id) !== a.id) continue;
        const theirs = history.get(`${b.id}\n${unit}`) ?? [];
        const n = Math.min(mine.length, theirs.length);
        if (n < 4 || mine.slice(-n).join() !== theirs.slice(-n).join()) continue;
        out.push({
          kind: 'duplicate', key: `duplicate:${a.uid}:${b.uid}`, scope: { account: b.uid, provider: b.provider }, severity: 'warning',
          title: `${a.name} and ${b.name} look like one account`,
          detail: `Their last ${n} balances are the same. If both keys open the same account, its spend is counted twice.`,
          evidence: [fact('Matching balances', n)], action: { text: 'Join them, or disconnect one.', go: `accounts/${b.uid}` },
        });
      }
    }
  }
  return out;
}

const identities = ({ store }) => openQuestions(store).map((q) => ({
  kind: 'identity', key: `identity:${q.uid}`, scope: { account: q.uid, provider: q.provider }, severity: 'warning',
  title: `Is ${q.name} the same account as ${q.old_name}?`,
  detail: `${q.files ? `${q.old_name} holds charges you added from files, and now ${providerName(q.provider)} is read with a key as well.`
    : q.told ? `Nobody wrote down whose account ${q.old_name} is, and ${q.name} is read with another key.`
      : `The key changed, and ${providerName(q.provider)} does not say which account a key belongs to.`} Until you answer, ${q.files || q.twice ? 'days that both know are counted twice' : 'the two are counted separately'}.`,
  evidence: [], action: { text: 'Say if it is the same account.', go: `accounts/${q.uid}` },
}));

/** Everything that is worth saying right now, most important first. */
export function findings(app) {
  const s = situation(app);
  const off = new Set(s.settings.alerts.off);
  const on = (kind, rule) => (off.has(kind) ? [] : rule());
  const list = off.has('spike') && off.has('step') ? [] : patterns(s);
  const all = [
    ...on('identity', () => identities(s)), ...on('duplicate', () => duplicates(s)), ...on('balance', () => balances(s)), ...on('quota', () => quotas(s)),
    ...on('budget', () => budgets(s)), ...on('sync', () => syncs(s)), ...on('step', () => steps(s, list)), ...on('spike', () => spikes(s, list)),
    ...on('quiet', () => quiet(s)), ...on('idle', () => idle(s)), ...on('development', () => development(s)), ...on('renewal', () => renewals(s)),
    ...on('credit', () => credits(s)), ...on('revision', () => revisions(s)),
  ];
  return all.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

// ---- Remembering -----------------------------------------------------------------------------

const encode = (f) => ({ kind: f.kind, severity: f.severity, scope: JSON.stringify(f.scope), title: f.title, detail: f.detail, evidence: JSON.stringify(f.evidence), action: JSON.stringify(f.action) });

/**
 * Bring the stored alerts in line with what is true now. Safe to call as often as you like: when
 * nothing changed, nothing is written.
 */
export function refreshAlerts(app) {
  const { store } = app;
  const now = app.now();
  const at = now.toISOString();
  const found = new Map(findings(app).map((f) => [f.key, f]));
  const known = new Map(store.all('SELECT * FROM alerts').map((a) => [a.key, a]));
  const work = [];
  const note = (id, state, f) => store.insert('alert_history', { alert_id: id, at, state, severity: f.severity, title: f.title });

  for (const f of found.values()) {
    const a = known.get(f.key);
    const next = encode(f);
    if (!a) {
      work.push(() => note(store.insert('alerts', { key: f.key, ...next, state: 'open', first_seen: at, last_seen: at, changed_at: at }), 'open', f));
      continue;
    }
    const worse = RANK[f.severity] < RANK[a.severity];
    const over = a.state === 'snoozed' && a.snoozed_until <= at;
    const again = a.state === 'resolved';
    const reopen = again || over || (worse && a.state !== 'open');
    const same = Object.entries(next).every(([k, v]) => a[k] === v);
    if (reopen) {
      work.push(() => {
        store.update('alerts', a.id, { ...next, state: 'open', snoozed_until: null, last_seen: at, changed_at: at, ...(again ? { first_seen: at, times: a.times + 1 } : {}) });
        note(a.id, 'open', f);
      });
    } else if (!same) {
      work.push(() => {
        store.update('alerts', a.id, { ...next, last_seen: at, ...(worse ? { changed_at: at } : {}) });
        if (worse) note(a.id, a.state, f);
      });
    }
  }
  for (const a of known.values()) {
    if (found.has(a.key) || a.state === 'resolved') continue;
    work.push(() => {
      store.update('alerts', a.id, { state: 'resolved', snoozed_until: null, changed_at: at });
      note(a.id, 'resolved', a);
    });
  }
  if (work.length && !app.readOnly) {
    store.write(() => {
      for (const change of work) change();
      store.run("DELETE FROM alerts WHERE state = 'resolved' AND changed_at < ?", new Date(now - KEEP_HISTORY_DAYS * 24 * HOUR).toISOString());
    });
  }
  return work.length;
}

const decode = (app) => (a) => ({
  id: a.id, key: a.key, kind: a.kind, kindName: ALERT_KINDS[a.kind] ?? a.kind, severity: a.severity, scope: JSON.parse(a.scope), title: a.title, detail: a.kind === 'sync' && isHushed(app) ? NOT_SAID : a.detail,
  evidence: JSON.parse(a.evidence), action: JSON.parse(a.action), state: a.state, snoozedUntil: a.snoozed_until, since: a.first_seen, changedAt: a.changed_at, times: a.times,
});

const shelf = new WeakMap();

/** Open alerts, worked out again whenever something was written or an hour has gone by. */
export function openAlerts(app) {
  const hour = Math.floor(app.now().getTime() / HOUR);
  const last = shelf.get(app);
  if (last && last.revision === app.store.revision && last.hour === hour) return last.list;
  refreshAlerts(app);
  const list = app.store.all("SELECT * FROM alerts WHERE state = 'open'").map(decode(app)).sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.changedAt.localeCompare(a.changedAt) || a.id - b.id);
  shelf.set(app, { revision: app.store.revision, hour, list });
  return list;
}

/**
 * Everything for the alerts page: what is open, what is put aside, and what happened before. One
 * that ended because nobody looks for its kind any more is not over: `watched` tells the two apart.
 */
export function listAlerts(app) {
  const open = openAlerts(app);
  const { off } = readSettings(app).alerts;
  const rest = app.store.all("SELECT * FROM alerts WHERE state <> 'open' ORDER BY changed_at DESC LIMIT 200").map(decode(app));
  return {
    open,
    snoozed: rest.filter((a) => a.state === 'snoozed'),
    dismissed: rest.filter((a) => a.state === 'dismissed'),
    past: rest.filter((a) => a.state === 'resolved').map((a) => ({ ...a, watched: !off.includes(a.kind) })),
    kinds: Object.entries(ALERT_KINDS).map(([id, name]) => ({ id, name })),
  };
}

export const findAlert = (app, id) => app.store.get('SELECT * FROM alerts WHERE id = ?', Number(id)) ?? (() => { throw notFound('This alert'); })();

export const alertHistory = (app, id) => app.store.all('SELECT at, state, severity, title FROM alert_history WHERE alert_id = ? ORDER BY id', findAlert(app, id).id).map((h) => ({ ...h }));

/** Hide it until it gets worse, or until the same thing happens again later. */
export const dismissAlert = (app, id) => setState(app, id, 'dismissed');
export const reopenAlert = (app, id) => setState(app, id, 'open');

export function snoozeAlert(app, id, days) {
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > 90) throw new UserError('Snooze for 1 to 90 days.', { field: 'days' });
  setState(app, id, 'snoozed', new Date(app.now().getTime() + n * 24 * HOUR).toISOString());
}

function setState(app, id, state, until = null) {
  const a = findAlert(app, id);
  if (a.state === 'resolved') throw new UserError('This is over already.', { code: 'conflict', status: 409 });
  const at = app.now().toISOString();
  app.store.write(() => {
    app.store.update('alerts', a.id, { state, snoozed_until: until, changed_at: at });
    app.store.insert('alert_history', { alert_id: a.id, at, state, severity: a.severity, title: a.title });
  });
}

