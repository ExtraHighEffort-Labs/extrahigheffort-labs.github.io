// A monthly allocation is a separate analysis. It never creates revenue or charges.
import { divRound, ONE, split, sum } from '../engine/money.mjs';
import { margin } from '../engine/simulation.mjs';
import { parseCsv } from './csv.mjs';
import { csvObjects, decimal } from './finance-records.mjs';
import { needText } from './input.mjs';
import { UserError } from './errors.mjs';

export const usageHeader = 'customer,tier,units,revenue,cac,weight';
export function parseUsage(text) {
  const seen = new Set();
  return csvObjects(parseCsv(text), usageHeader).map((r) => {
    const customer = needText(r.customer, 'customer', 'Customer');
    if (seen.has(customer)) throw new UserError('Use one line per customer per month.');
    seen.add(customer);
    const tier = needText(r.tier, 'tier', 'Tier');
    if (!/^\d{1,9}$/.test(r.units)) throw new UserError('Use whole usage counts, including zero when known.');
    return { customer, tier, units: Number(r.units), revenue: decimal(r.revenue, 'revenue'),
      cac: r.cac === '' ? null : decimal(r.cac, 'acquisition cost'), weight: decimal(r.weight || r.units, 'weight') };
  });
}

const ratio = (value, n) => value == null || !n ? null : divRound(value, BigInt(n));
function summary(people, cost) {
  const sales = sum(people.map((r) => r.revenue));
  const units = people.reduce((s, p) => s + p.units, 0);
  const paying = people.filter((r) => r.revenue > 0n).length;
  const profit = cost === null ? null : sales - cost;
  return { sales, cost, profit, margin: margin(profit, sales), units, active: people.length, paying,
    perActive: ratio(cost, people.length), perPaying: ratio(cost, paying), perUnit: ratio(cost, units),
    freeCost: cost === null ? null : sum(people.filter((r) => r.revenue === 0n).map((r) => r.cost)) };
}

export function customers(rows, cost) {
  if (!rows.some((r) => r.weight > 0n)) throw new UserError('Add a positive allocation weight when nobody used the product.');
  const pieces = cost === null ? null : split(cost, rows.map((r) => r.weight));
  const groups = new Map();
  const people = rows.map(({ customer, tier, units, revenue, cac }, i) => {
    const allocated = pieces?.[i] ?? null;
    const profit = allocated === null ? null : revenue - allocated;
    const row = { customer, tier, units, revenue, cost: allocated, profit, margin: margin(profit, revenue),
      perUnit: ratio(allocated, units), cac, payback: cac !== null && profit > 0n ? divRound(cac * ONE, profit) : null };
    if (!groups.has(tier)) groups.set(tier, []);
    groups.get(tier).push(row);
    return row;
  });
  const tiers = [...groups].map(([tier, list]) => ({ tier, ...summary(list, cost === null ? null : sum(list.map((r) => r.cost))) }));
  return { ...summary(people, cost), people, tiers };
}
