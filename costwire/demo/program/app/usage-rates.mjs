// Average recorded rates before account credits. Retain the original numerators for replay.
import { isMoney } from '../engine/units.mjs';
import { eachLine } from './spend.mjs';

export function usageRates(q, currency = null) {
  const samples = new Map();
  const cells = q.cells.filter((c) => (currency ? c.unit === currency : isMoney(c.unit)) && c.kind === 'usage' && c.class !== 'incomplete');
  eachLine(q, cells, (c, line, amount) => {
    if (!line.used?.quantity || !line.item || amount <= 0n) return;
    const key = JSON.stringify([c.provider, line.item, line.used.measure, c.unit]);
    const r = samples.get(key) ?? { provider: c.provider, model: line.item, unit: c.unit, measure: line.used.measure, price: 0n, quantity: 0n };
    r.price += amount;
    r.quantity += line.used.quantity;
    samples.set(key, r);
  }, { used: true });
  return [...samples.values()];
}
