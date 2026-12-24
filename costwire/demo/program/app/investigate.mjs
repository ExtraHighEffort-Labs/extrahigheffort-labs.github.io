// What is behind an alert about unusual spend: which part went up, by how much, and since when.
//
// It starts from the same finding as the alert, so the two cannot disagree. What the increase is
// made of comes from change.mjs, and here is what an alert knows on top: which days are usual, when
// it began, whether it goes on, and what of it is not known.

import { addDays, eachDay, maxDay, minDay } from '../engine/days.mjs';
import { dayState, isGap, isSolid } from '../engine/coverage.mjs';
import { standsOut } from '../engine/anomaly.mjs';
import { typicalDays } from '../engine/change.mjs';
import { formatAmount as say } from '../engine/units.mjs';
import { findAlert, higherLevels, knownDays, openAlerts, patterns, situation, unusualDay, unusualDays } from './alerts.mjs';
import { countingNotes, ledBy, linkFor, listed, publicOf, splitChange, usedWords, whereOf, whyWords } from './change.mjs';
import { UserError } from './errors.mjs';
import { longDay, naming } from './query.mjs';
import { isEarly } from './spend.mjs';

/** The kinds of alerts that have something to look into. */
export const INVESTIGATED = ['spike', 'step'];

const FEW_DAYS = 14;

const over = () => new UserError('This is over, or the amounts have changed since. What it was based on is still in the alert.', { code: 'conflict', status: 409 });

/** What went up in one project: how much it costs now and usually, and the days that stand for both. */
function casesOf(s, alert) {
  const list = patterns(s);
  if (alert.kind === 'spike') {
    const found = unusualDays(s, list).find((f) => f.key === alert.key);
    return found?.most.map((f) => ({ x: f, day: f, now: f.amount, usual: f.usual, nowDays: [f.day], usualDays: typicalDays(f.compared.map((d) => [d, f.of(d)]), f.usual) }));
  }
  const found = higherLevels(s, list).find((f) => f.key === alert.key);
  if (!found) return undefined;
  const { x, woke, hit, recent, compared } = found;
  return [woke ? { x, woke, now: woke.total, usual: 0n, nowDays: recent.filter((d) => x.of(d) > 0n), usualDays: [], compared }
    : { x, hit, now: hit.perDay, usual: hit.usual, nowDays: recent, usualDays: compared }];
}

/**
 * Why an alert about unusual spend is there.
 *
 * @returns {{ alert: number, kind: string, project: object|null, labels: { now: string, usual: string }, changes: object[], certainty: string[] }}
 *   changes  one for each currency: what it costs now and usually, and what that is made of
 */
export function investigate(app, id) {
  openAlerts(app); // what is over by now is no longer there to look into
  const alert = findAlert(app, id);
  if (!INVESTIGATED.includes(alert.kind)) throw new UserError('CostWire only looks into unusual days and higher costs. This alert says all there is to know.');
  const s = situation(app);
  const cases = alert.state === 'resolved' ? undefined : casesOf(s, alert);
  if (!cases) throw over();

  const byUnit = [...Map.groupBy(cases, (c) => c.x.unit)].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const only = cases.length === 1 ? cases[0] : null;
  const names = naming(app, s.book);
  const changes = byUnit.map(([unit, some]) => changeOf(s, names, unit, some, cases.length > 1));
  return {
    alert: alert.id, kind: alert.kind,
    project: only && only.x.project !== null ? { ...names.project(only.x.project), budget: budgetOf(app, s.book.projects.get(only.x.project).uid) } : null,
    labels: alert.kind === 'spike' ? { now: longDay(cases[0].day.day), usual: only?.day.sometimes ? 'A usual day of use' : 'A usual day' } : only.woke ? { now: 'In the last days', usual: 'Before' } : { now: 'Per day now', usual: 'Per day before' },
    changes: changes.map(({ lead, ...change }) => publicOf(change)),
    certainty: certainty(s, cases, changes, names),
  };
}

const budgetOf = ({ store }, uid) => store.get("SELECT uid FROM budgets WHERE scope = 'project' AND target = ? AND status = 'active' ORDER BY id", uid)?.uid ?? null;

/** An increase in one currency. `several`: the alert is about more than one project. */
function changeOf(s, names, unit, cases, several) {
  const short = shortOf(s, cases);
  const byProject = new Map(cases.map((c) => [c.x.project, { of: c, first: c.nowDays.reduce(minDay), isNow: new Set(c.nowDays), isUsual: new Set(c.usualDays) }]));
  const days = cases.flatMap((c) => c.nowDays);
  const split = splitChange({
    unit, cases, names, short, fresh: !cases[0].woke,
    order: several ? ['project', 'account', 'source', 'item'] : ['item', 'source', 'account'],
    reads: [{ app: s.app, book: s.book, cells: cases.flatMap((c) => c.x.cells) }],
    sideOf: ({ project, day }) => { const { of, first, isNow, isUsual } = byProject.get(project); return { of, now: isNow.has(day), usual: isUsual.has(day), earlier: day < first }; },
    linkTo: linkFor({ from: days.reduce(minDay), to: days.reduce(maxDay), kind: 'usage', unit, currency: 'none', project: cases.map((c) => names.project(c.x.project).key) }),
  });
  const { extra, parts, faceOf, isNew } = split;
  const lead = faceOf('source', parts.source[0].key);
  const course = several ? null : courseOf(s, cases[0], parts.account[0].key);
  const [top] = parts.item;
  return {
    ...split,
    since: course?.since ?? null, state: course?.state ?? null, perMonth: course?.perMonth ?? null,
    summary: [
      ledBy(several ? names.project(parts.project[0].key).name : whereOf(lead), several ? parts.project : parts.source, extra, unit, short.size > 0),
      cases.length > 1 && parts.account.length === 1 && `All of them use ${names.account(parts.account[0].key).name}.`,
      cases.length > 1 && parts.account.length > 1 && `By account, ${say(parts.account[0].extra, unit)} came from ${names.account(parts.account[0].key).name}.`,
      whyWords(split, { added: 'what is not there on a usual day', ended: 'what is usually there and was not' }),
      parts.item.length > 1 && `What ${cases[0].woke ? 'cost' : 'went up'} most is ${faceOf('item', top.key).name}: ${say(top.now, unit)}${cases[0].woke ? '.' : top.usual > 0n ? `, up from ${say(top.usual, unit)}.` : isNew('item', top.key) ? '. Nothing is recorded for it in the weeks before.' : '. It is not part of a usual day.'}`,
      usedWords(split.used(top), unit),
      ...(course?.says ?? []),
    ].filter(Boolean),
    days: daysOf(s, cases), lead,
  };
}

/**
 * Whether what an account cost on a day is known in full. One that is not read any more tells
 * nothing about later days, unless another one took over: then it is up to that one.
 */
function isTold(s, id) {
  const a = s.book.accounts.get(id);
  if (a.live) {
    const known = new Set(knownDays(s, a));
    return (day) => known.has(day);
  }
  const heir = [...s.book.accounts.values()].find((other) => other.replaces === id);
  const isToldLater = heir?.since ? isTold(s, heir.id) : () => false;
  return (day) => (a.until === null || day > a.until ? Boolean(heir?.since) && (day < heir.since || isToldLater(day)) : isSolid(dayState(a.records.get(day), day, contextOf(s, a)).state));
}

/** The accounts whose days are not known in full, so that what they came to is a minimum. */
function shortOf(s, cases) {
  const days = [...new Set(cases.flatMap((c) => (c.day ? c.nowDays : c.nowDays.filter((d) => d < s.today))))];
  const accounts = new Set(cases.flatMap(({ x }) => [...x.accounts]));
  return new Set([...accounts].filter((id) => !days.every(isTold(s, id))));
}

/**
 * When it began, whether it goes on, and what it would come to if it did.
 *
 * @param {number} lead  the account that went up most
 */
function courseOf(s, { x, day: f, usual, woke, hit, compared }, lead) {
  if (woke) {
    // Also a day that is not known in full, once something was found on it.
    const since = [...x.days].filter(([day, amount]) => amount > 0n && day > compared[0]).map(([day]) => day).reduce(minDay);
    return { state: null, since, perMonth: null, says: [`The first of it was on ${longDay(since)}.`] };
  }
  if (hit) {
    // Back from the last full day, as long as every one of them cost more than a day did before.
    const until = x.known.findIndex((d) => x.of(d) <= usual);
    const run = until < 0 ? x.known : x.known.slice(0, until);
    const [last] = x.known;
    if (!run.length) return { state: 'unknown', since: null, perMonth: null, says: [`On ${longDay(last)}, the last full day, it came to ${say(x.of(last), x.unit)}, no more than a day did before.`] };
    return { state: 'going_on', since: run.at(-1), perMonth: hit.perMonth, says: run.length > 1 ? [`Every full day since ${longDay(run.at(-1))} cost more than a day did before.`] : [] };
  }
  const context = { total: f.total, unit: f.unit, sensitivity: s.settings.alerts.sensitivity };
  const spentBy = (account) => { const days = new Map(); for (const c of x.cells) if (c.account === account) days.set(c.day, (days.get(c.day) ?? 0n) + c.amount); return (day) => days.get(day) ?? 0n; };
  // Where one account explains the day, it alone says whether it goes on: another one that cannot be read does not matter.
  const alone = spentBy(lead);
  const others = (day) => x.of(day) - alone(day);
  const isAlone = standsOut(alone(f.day), f.compared.map(alone), context) !== null && standsOut(others(f.day), f.compared.map(others), context) === null;
  const of = isAlone ? alone : x.of;
  const tellers = (isAlone ? [lead] : [...x.accounts]).map((id) => ({ id, told: isTold(s, id) })).filter(({ id, told }) => s.book.accounts.get(id).live || told(f.day)); // one that was not read any more by then has no part in it
  const isFull = (day) => tellers.every(({ told }) => told(day));
  const isHigh = (day) => standsOut(of(day), f.compared.map(of), context) !== null;

  let since = f.day;
  while (unusualDay(s, x, addDays(since, -1))) since = addDays(since, -1);
  const after = f.day < s.today ? eachDay(addDays(f.day, 1), s.today).reverse() : [];
  const last = after.find((day) => day < s.today && isFull(day));
  // Even a day that is not final says that it goes on, once what is known of it is that much.
  const high = after.find((day) => (!last || day >= last) && isHigh(day));
  const soFar = high || last ? undefined : after.find((day) => day < s.today && of(day) > 0n);
  const between = after.filter((day) => day < (high ?? last));
  const isBack = high && between.some((day) => isFull(day) && !isHigh(day));
  const state = f.day === s.today ? 'today' : isBack ? 'back' : high ? 'going_on' : last ? 'over' : 'unknown';
  // What a day of use adds to a month depends on how many of them there are, and nobody knows that.
  const perMonth = ['over', 'back'].includes(state) || soFar || f.sometimes ? null : f.extra * 30n;
  const who = isAlone && x.accounts.size > 1 ? s.book.accounts.get(lead).name : 'it';
  const ended = () => {
    const more = between.find(isHigh);
    const now = `n ${longDay(last)}, the last full day, ${cameTo(last)}.`;
    if (more) return `There were more days like this, the last one known is ${longDay(more)}. O${now}`;
    return between.every(isFull) ? `It did not go on: o${now}` : `O${now} Not every day in between is known in full.`;
  };
  const cameTo = (day) => `${who} came to ${say(of(day), f.unit)}`;
  return {
    state, since, perMonth,
    says: [
      since < f.day && `The first of these days was ${longDay(since)}.`,
      state === 'unknown' && `No day since then is final, so whether it goes on cannot be said yet.${soFar ? ` So far, ${cameTo(soFar)} on ${longDay(soFar)}.` : ''}`,
      state === 'over' && ended(),
      high && `${isBack ? 'It came back' : 'It goes on'}: ${high === s.today ? `today, ${cameTo(high)} so far` : `on ${longDay(high)}, ${cameTo(high)}`}.`,
      perMonth !== null && `If every day were like ${f.day === s.today ? 'today' : 'this one'}, that would be ${say(perMonth, f.unit)} more in 30 days.`,
    ].filter(Boolean),
  };
}

const contextOf = (s, a) => ({ today: s.today, since: a.since, settleHours: a.settleHours });
const liveOf = (s, cases) => s.live.filter((a) => cases.some((c) => c.x.accounts.has(a.id)));

/** Every day of the last five weeks, and whether something is missing on it. */
function daysOf(s, cases) {
  const live = liveOf(s, cases);
  return eachDay(addDays(s.today, -35), s.today).map((day) => {
    const gaps = live.map((a) => [a, dayState(a.records.get(day), day, contextOf(s, a))]).filter(([, { state }]) => isGap(state));
    const early = gaps.filter(([a, { reason }]) => isEarly(a, { to: day, reason }));
    return { day, amount: cases.reduce((sum, c) => sum + c.x.of(day), 0n), gap: gaps.length > early.length, early: early.length > 0 };
  });
}

const HOW = { estimated: 'is estimated, for example from a balance that fell', allocated: 'is a total that was divided by usage', incomplete: 'is a minimum, because something in it could not be read', manual: 'is from a file you added' };

/** How far all of this can be relied on, in words. */
function certainty(s, cases, changes, names) {
  const out = [];
  const [{ day: f, woke, x }] = cases;
  const live = liveOf(s, cases);
  if (f?.day === s.today || (woke && x.of(s.today) > 0n)) out.push('Today is not over. This is what is known so far.');
  if (f && f.day < s.today) {
    const states = live.map((a) => [a.name, dayState(a.records.get(f.day), f.day, contextOf(s, a)).state]);
    const gone = states.filter(([, state]) => isGap(state)).map(([name]) => name);
    const late = states.filter(([, state]) => state === 'settling').map(([name]) => name);
    if (gone.length) out.push(`${listed(gone)} could not be read in full for this day. What is missing would come on top.`);
    if (late.length) out.push(`${listed(late)} may still add to this day.`);
  }
  if (!f) {
    // Only full days are compared. One that is not says nothing, and may have cost a lot.
    const from = cases[0].nowDays.reduce(minDay);
    const open = eachDay(woke ? courseOf(s, cases[0]).since : from, addDays(s.today, -1)).filter((day) => !x.known.includes(day));
    const names = live.filter((a) => !open.every(isTold(s, a.id))).map((a) => a.name);
    if (names.length) out.push(`Some of the last days are not known in full for ${listed(names)}. They are left out.`);
  }
  const [filed, ended] = [true, false].map((isFile) => [...shortOf(s, cases)].map((id) => s.book.accounts.get(id)).filter((a) => !a.live && (a.status === 'file') === isFile).map((a) => a.name));
  if (filed.length) out.push(`No file from ${listed(filed)} covers all of these days. What is missing would come on top.`);
  if (ended.length) out.push(`${listed(ended)} ${ended.length === 1 ? 'is' : 'are'} not read any more. What ${ended.length === 1 ? 'it' : 'they'} cost since then is unknown.`);
  if (f) {
    const fewest = Math.min(...cases.map((c) => c.day.compared.length));
    if (fewest < FEW_DAYS) out.push(`Only ${fewest} full days could be compared.`);
  }
  for (const [name, words] of Object.entries(HOW)) {
    const found = changes.filter((c) => c.classes.has(name));
    if (found.length) out.push(`${found.length === changes.length && changes.every((c) => c.classes.size === 1) ? 'All' : 'Part'} of it ${words}.`);
    else if (changes.some((c) => c.usually.has(name))) out.push(`Part of what is usual ${words}.`);
  }
  if (!out.length) out.push('The provider reported every amount, and the days that are compared were read in full.');
  if (cases.length === 1 && changes[0].lead.kind === 'none') out.push(`${changes[0].lead.accountName} does not say which key or project it was.`);
  if (s.book.credits.length) out.push('All amounts are before credits.');
  out.push(...countingNotes(changes, names));
  return out;
}
