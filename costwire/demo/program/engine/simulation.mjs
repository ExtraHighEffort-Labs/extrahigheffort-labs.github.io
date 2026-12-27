// Hypothetical amounts only. This pure model is shared by the live editor and all other clients.
import { divRound, LARGEST, max, min, ONE, parseAmount, sum, toDecimal, toFixed } from './money.mjs';
import { currencyCode, currencyDigits } from './units.mjs';

const P = 100n * ONE;
const MAX = 1_000_000_000;
const fail = (message) => { throw new RangeError(message); };
const count = (v) => /^\d{1,10}$/.test(String(v)) && Number(v) <= MAX && ['number', 'string'].includes(typeof v)
  ? Number(v) : fail('Use whole counts between 0 and one billion.');
function amount(v, label, cap = LARGEST) {
  if (typeof v === 'string' && /^\d+(?:\.\d{1,9})?$/.test(v) && v.length <= 24) {
    const n = parseAmount(v, { sum: true });
    if (n <= cap) return n;
  }
  fail(`Check ${label}. Enter a non-negative decimal with up to nine places. Percentages stop at 100.`);
}
const label = (v) => typeof v === 'string' && v.trim() && v.length <= 80 ? v.trim() : fail('Name each tier, provider and model.');
export const margin = (profit, sales) => profit != null && sales > 0n ? toFixed(divRound(profit * P, sales), 2) : null;

function read(input) {
  const unit = currencyCode(input?.currency);
  if (!unit || typeof input.currency !== 'string') fail('Choose a currency.');
  if (input.reference !== undefined && (typeof input.reference !== 'string' || input.reference.length > 240)) fail('Use a short text reference.');
  if (!Array.isArray(input.tiers) || !input.tiers.length || input.tiers.length > 12) fail('Use 1 to 12 tiers.');
  const tiers = input.tiers.map((t) => ({
    name: label(t?.name), customers: count(t.customers), price: amount(t.price, 'price'), usage: count(t.usage),
  }));
  if (tiers.some((t) => t.price === 0n)) fail('Use the free user field for a zero price.');
  const result = { unit, tiers, provider: label(input.provider), model: label(input.model) };
  for (const key of ['free', 'freeUsage', 'limit']) result[key] = count(input[key]);
  for (const key of ['rate', 'hosting', 'overhead', 'perPayment', 'upgrade']) result[key] = amount(input[key], key);
  for (const key of ['fee', 'target', 'growth', 'churn']) result[key] = amount(input[key], key, P);
  const steps = input.steps === undefined ? [] : input.steps;
  if (!Array.isArray(steps) || steps.length > 11) fail('Use at most twelve capacity thresholds.');
  result.capacity = [{ limit: result.limit, upgrade: result.upgrade }];
  for (const step of steps) {
    const limit = count(step?.limit);
    if (limit <= result.capacity.at(-1).limit) fail('Each capacity threshold must be higher than the previous one.');
    result.capacity.push({ limit, upgrade: amount(step.upgrade, 'capacity upgrade') });
  }
  return result;
}

function month(s, tiers, free = s.free) {
  const customers = tiers.reduce((n, t) => n + t.customers, 0);
  const revenue = sum(tiers.map((t) => BigInt(t.customers) * t.price));
  const fees = divRound(revenue * s.fee, P) + s.perPayment * BigInt(customers);
  const units = sum(tiers.map((t) => BigInt(t.customers) * BigInt(t.usage))) + BigInt(free) * BigInt(s.freeUsage);
  const usage = s.rate * units;
  let upgrades = 0;
  let fixed = s.hosting + s.overhead;
  for (const step of s.capacity) {
    if (customers + free <= step.limit) break;
    fixed += step.upgrade;
    upgrades++;
  }
  const cost = fees + usage + fixed;
  const profit = revenue - cost;
  return { customers, free, upgrades, scaled: upgrades > 0, revenue, fees, usage, fixed, cost, profit, margin: margin(profit, revenue) };
}

function forecast(s, growth) {
  let tiers = s.tiers;
  const months = [];
  for (let i = 0; i < 12; i++) {
    months.push(month(s, tiers));
    tiers = tiers.map((t) => ({ ...t, customers: Number(divRound(BigInt(t.customers) * (P + growth - s.churn), P)) }));
  }
  const annual = {};
  for (const key of ['revenue', 'fees', 'usage', 'fixed', 'cost', 'profit']) annual[key] = sum(months.map((m) => m[key]));
  annual.margin = margin(annual.profit, annual.revenue);
  return { months, annual };
}

// First feasible count within one flat hosting band. A step can make the total
// unprofitable a second time, so testing the whole range as one would be wrong.
function first(low, high, passes) {
  if (low > high) return null;
  if (passes(low)) return low;
  if (!passes(high)) return null;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (passes(mid)) high = mid;
    else low = mid;
  }
  return high;
}

function maximum(passes) {
  if (!passes(0) || passes(MAX)) return null;
  return first(0, MAX, (n) => !passes(n)) - 1;
}

function solve(s, months) {
  const [tier, ...others] = s.tiers;
  const model = (patch) => month(s, [{ ...tier, ...patch }, ...others]);
  const otherCustomers = others.reduce((n, t) => n + t.customers, 0);
  const earns = (customers) => model({ customers }).profit >= 0n;
  let customers = null;
  let lower = 0;
  for (const { limit } of s.capacity) {
    const edge = limit - s.free - otherCustomers;
    if (edge < lower) continue;
    customers = first(lower, edge, earns);
    if (customers !== null) break;
    lower = edge + 1;
  }
  customers ??= first(lower, MAX, earns);
  const usage = tier.customers ? maximum((usage) => model({ usage }).profit >= 0n) : null;
  const free = maximum((n) => month(s, s.tiers, n).profit >= 0n);
  // Charge in whole minor units. The minimum never rounds down to a price that misses the target.
  const step = 10n ** BigInt(9 - currencyDigits(s.unit));
  const meets = (n) => {
    const { profit, revenue } = model({ price: n * step });
    return profit * P >= s.target * revenue;
  };
  let price = null;
  if (tier.customers) {
    let lo = 0n;
    let hi = LARGEST / step;
    if (meets(1n)) price = step;
    else if (s.fee + s.target < P && meets(hi)) {
      while (hi - lo > 1n) {
        const mid = (hi + lo) / 2n;
        if (meets(mid)) hi = mid;
        else lo = mid;
      }
      price = hi * step;
    }
  }
  // One acquired subscriber, average monthly contribution, discounted for survival.
  let survival = ONE;
  let cac = 0n;
  for (const m of months) {
    if (!m.customers) { if (survival) cac = null; break; }
    cac += divRound(m.profit * survival, BigInt(m.customers) * ONE);
    survival = divRound(survival * (P - s.churn), P);
  }
  const usageState = !tier.customers ? 'empty' : usage !== null ? 'bounded' : model({ usage: 0 }).profit < 0n ? 'loss' : s.rate === 0n ? 'unmetered' : 'above';
  const freeState = free !== null ? 'bounded' : month(s, s.tiers, 0).profit < 0n ? 'loss'
    : !s.freeUsage || !s.rate ? 'unmetered' : 'above';
  const totalCustomers = customers === null ? null : customers + otherCustomers;
  return { price, customers, totalCustomers, usage, free, usageState, freeState, cac: cac !== null && cac >= 0n ? cac : null };
}

/** Explore one percentage change without compounding slider moves or editing the working model. */
export function previewPrice(input, tier, percent) {
  const s = read(input);
  if (!Number.isInteger(tier) || !s.tiers[tier] || !Number.isInteger(percent) || percent < -50 || percent > 100) fail('Choose a tier and a change from −50% to +100%.');
  if (percent === 0) return input;
  const price = divRound(s.tiers[tier].price * BigInt(100 + percent), 100n);
  if (price < 1n || price > LARGEST) fail('That change puts the price outside the supported range.');
  return { ...input, tiers: input.tiers.map((r, i) => i === tier ? { ...r, price: toDecimal(price) } : r) };
}

export function simulate(input) {
  const s = read(input);
  const expected = forecast(s, s.growth);
  const cases = [['Worst', max(0n, s.growth - 5n * ONE)], ['Expected', s.growth], ['Best', min(P, s.growth + 5n * ONE)]]
    .map(([name, growth]) => ({ name, growth, ...((growth === s.growth) ? expected : forecast(s, growth)).annual }));
  // Higher growth can amplify losses.
  const sorted = cases.toSorted((a, b) => a.profit < b.profit ? -1 : a.profit > b.profit ? 1 : 0);
  return { basis: 'hypothetical', unit: s.unit, ...expected, limits: solve(s, expected.months),
    cases: [{ ...sorted[0], name: 'Worst' }, cases[1], { ...sorted.at(-1), name: 'Best' }] };
}
