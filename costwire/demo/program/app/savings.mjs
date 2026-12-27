// Savings are alternatives. Two suggestions about one invoice must never be added together.
import { divRound, parseAmount, toDecimal as parseText } from '../engine/money.mjs';
import { perYear } from '../engine/schedule.mjs';
import { listExpenses } from './expenses.mjs';
import { records } from './finance-records.mjs';
import { idle, situation } from './alerts.mjs';
import { ask } from './query.mjs';
import { usageRates } from './usage-rates.mjs';

export const reasons = {
  duplicate: ['Possible overlap', 'Check owners and seats. Move remaining work before cancelling one copy.', 'Similar names can be separate contracts.'],
  increase: ['Price increase', 'Check seat counts and ask the vendor to honor the old price.', 'The previous rate may have expired.'],
  annual: ['Annual billing', 'Confirm the annual quote and switch at renewal if cash permits.', 'Upfront commitment reduces flexibility.'],
  idle: ['Underused infrastructure', 'Check peak load, snapshot data and resize one instance.', 'Less capacity for bursts.'],
  unused: ['Unused subscription', 'Export your data and cancel before the next renewal.', 'Historical data or access may disappear.'],
  oversized: ['Oversized plan', 'Compare peak usage with the lower plan and change at renewal.', 'Lower quotas can trigger overages.'],
  model: ['Alternative AI model or provider', 'Compare the same workload on a test set before switching.', 'Quality, latency and data terms may change.'],
  recurring: ['Optional recurring expense', 'Review usage with its owner and remove the optional add-on.', 'Other workflows may rely on it.'],
};

// Compare like measures and token directions only. Price ratios retain full precision,
// and the hypothetical workload never enters the ledger or the verified savings column.
function alternatives(app) {
  const q = ask(app, { period: 'last_month', currency: 'none' });
  const candidates = usageRates(q).filter((r) => ['tokens', 'thousand tokens', 'images', 'characters'].includes(r.measure));
  const group = (r) => JSON.stringify([r.unit, r.measure, ...['input', 'output', 'cache', 'reasoning', 'batch', 'audio'].map((s) => r.model.toLowerCase().includes(s))]);
  const cheapest = new Map();
  for (const r of candidates) {
    const key = group(r);
    const best = cheapest.get(key);
    if (!best || r.price * best.quantity < best.price * r.quantity) cheapest.set(key, r);
  }
  const ideas = [];
  for (const r of candidates) {
    const other = cheapest.get(group(r));
    if (other === r) continue;
    const monthly = r.price - divRound(other.price * r.quantity, other.quantity);
    if (monthly <= 0n) continue;
    const [title, steps, tradeoff] = reasons.model;
    const evidence = `${q.period.from.slice(0, 7)} · ${parseText(r.quantity)} ${r.measure} for ${parseText(r.price)} ${r.unit}. ${other.provider} / ${other.model} cost ${parseText(other.price)} ${r.unit} for ${parseText(other.quantity)} ${r.measure}. Same volume at the lower recorded rate, before credits.`;
    ideas.push({ id: 'rate/' + JSON.stringify([r.unit, r.provider, r.model, r.measure, other.provider, other.model]),
      title, name: `${r.provider} / ${r.model}`, reason: 'model', confidence: 'Low', evidence, steps, tradeoff, unit: r.unit,
      monthly, annual: monthly * 12n, baseline: r.price, shares: [] });
  }
  return ideas.sort((a, b) => a.unit.localeCompare(b.unit) || (a.monthly > b.monthly ? -1 : a.monthly < b.monthly ? 1 : 0)).slice(0, 50);
}

export function opportunities(app) {
  const { today, expenses } = listExpenses(app);
  const active = expenses.filter((e) => e.state === 'active');
  const ideas = idle(situation(app)).map((a) => {
    const { amount, unit } = a.evidence[0];
    const monthly = parseAmount(amount) * 730n;
    return { id: a.key, name: a.title, unit, annual: monthly * 12n, monthly, baseline: monthly,
      reason: 'idle', title: reasons.idle[0], evidence: a.detail, confidence: 'Medium',
      steps: a.action.text, tradeoff: 'Confirm snapshots and recovery needs first.', shares: [] };
  });
  ideas.push(...alternatives(app));
  const seen = new Map();
  const reviews = new Map(records(app, 'review').map((r) => [r.expense, r]));
  for (const e of active) {
    const add = (reason, annual, evidence, confidence) => {
      if (annual <= 0n) return;
      const [title, steps, tradeoff] = reasons[reason];
      ideas.push({ id: `${e.uid}/${reason}`, expense: e.uid, name: e.name, unit: e.unit, annual, monthly: divRound(annual, 12n),
        baseline: e.perMonth, reason, title, evidence, confidence, steps, tradeoff, shares: e.shares });
    };
    const key = JSON.stringify([e.name.trim().toLowerCase(), e.vendor?.toLowerCase(), e.unit]);
    if (seen.has(key)) add('duplicate', e.perYear, `Two active subscriptions named ${e.name}. Compare with ${seen.get(key)}.`, 'Low');
    else seen.set(key, e.uid);
    const old = e.prices.filter((r) => r.from <= today).at(-2);
    if (old && old.amount < e.amount) add('increase', e.perYear - perYear(old.amount, e),
      `The recorded price rose on ${e.priceFrom} from ${parseText(old.amount)} to ${parseText(e.amount)} ${e.unit}.`, 'Medium');
    const r = reviews.get(e.uid);
    if (r && r.unit === e.unit) add(r.reason, e.perYear - parseAmount(r.quote) * (r.reason === 'annual' ? 1n : 12n),
      `${r.evidence} · ${r.quote} ${r.unit} per ${r.reason === 'annual' ? 'year' : 'month'} compared with ${parseText(e.perYear)} ${e.unit} per year.`, 'Medium');
  }
  const actions = records(app, 'action').map((a) => {
    const e = expenses.find((r) => r.uid === a.expense && r.unit === a.unit);
    const after = e?.state === 'ended' ? 0n : e?.state === 'active' ? e.perMonth : null;
    const measured = a.state === 'implemented' && after !== null && today > a.day && (e.state === 'ended' || e.priceFrom > a.day || after !== parseAmount(a.baseline, { sum: true }));
    const confirmed = a.actual != null;
    return { ...a, observed: confirmed ? parseAmount(a.baseline, { sum: true }) - parseAmount(a.actual) : measured ? parseAmount(a.baseline, { sum: true }) - after : null,
      source: confirmed ? 'Manually confirmed' : measured ? 'Recorded rate' : 'Awaiting evidence' };
  });
  const hidden = new Set(actions.filter((a) => !a.until || a.until > today).map((a) => a.id));
  return { active, ideas: ideas.filter((i) => !hidden.has(i.id)), actions: actions.filter((a) => hidden.has(a.id)) };
}
