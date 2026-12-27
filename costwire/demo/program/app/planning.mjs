// Stored assumptions and monthly allocations. Only the selected ledger slice supplies actuals.
import { addDays, dayOf, isDay, monthOf } from '../engine/days.mjs';
import { total } from '../engine/figures.mjs';
import { divRound, ONE, parseAmount } from '../engine/money.mjs';
import { simulate } from '../engine/simulation.mjs';
import { customers, parseUsage } from './customers.mjs';
import { decimal, putRecord, readRecord, records } from './finance-records.mjs';
import { needCurrency, needText, oneOf } from './input.mjs';
import { UserError } from './errors.mjs';
import { opportunities, reasons } from './savings.mjs';
import { ask } from './query.mjs';
import { coverage } from './spend.mjs';
import { usageRates } from './usage-rates.mjs';
import { contribution } from './revenue.mjs';
import { findProject } from './projects.mjs';


export function scenario(input) {
  try { return simulate(input); }
  catch (error) { throw new UserError(error instanceof RangeError ? error.message : 'Check the scenario fields.'); }
}

export function baseline(app, { month, project, currency }) {
  const q = ask(app, { month, project, currency: 'none' });
  const f = total(q.cells).units.get(currency);
  const incomplete = coverage(q).length > 0 || f?.classes.incomplete !== undefined;
  const unit = contribution(app, { month, project, currency: 'none' }).units.find((u) => u.unit === currency);
  const rates = usageRates(q, currency).map(({ price, quantity, unit: _, ...r }) => ({ ...r, rate: divRound(price * ONE, quantity) }))
    .filter((r) => r.rate > 0n && r.model.length <= 80).slice(0, 100);
  return { cost: incomplete ? null : f?.net ?? null, recorded: f?.net ?? null, classes: f?.classes ?? {}, rates, incomplete, through: q.period.through,
    fees: unit && (unit.income || unit.refunds || unit.discounts || unit.passedOn || unit.fees) ? unit.fees : null,
    sales: unit && (unit.income || unit.refunds || unit.discounts || unit.passedOn) ? unit.sales : null };
}

export function plan(app, options = {}) {
  const today = dayOf(app.now());
  const month = options.month || monthOf(today);
  const project = options.project || '';
  const currency = needCurrency(options.currency ?? 'USD');
  const scope = { month, project, currency };
  const all = opportunities(app);
  // Only compare an entire bill with a project when it pays that entire bill.
  const belongs = (r) => !project || r.shares?.some((s) => s.project === project && s.share === 1_000_000);
  const active = all.active.filter(belongs);
  const ideas = all.ideas.filter(belongs);
  const actions = all.actions.filter(belongs);
  const saved = records(app, 'usage').filter((r) => r.project === project && r.currency === currency);
  const current = saved.find((r) => r.month === month);
  const detail = current && customers(parseUsage(current.text), parseAmount(current.cost, { sum: true }));
  const history = saved.map((r) => {
    const { sales, cost, profit, margin, active, perUnit } = r.summary ?? customers(parseUsage(r.text), parseAmount(r.cost, { sum: true }));
    const exact = (v) => v == null || typeof v === 'bigint' ? v : parseAmount(v, { sum: true });
    return { month: r.month, measure: r.measure, sales: exact(sales), cost: exact(cost), profit: exact(profit), margin, active, perUnit: exact(perUnit) };
  });
  const scenarios = records(app, 'scenario').filter((s) => !project || s.project === project);
  return { ...scope, today, baseline: baseline(app, scope), scenarios, ideas, actions, reasons,
    active: active.map(({ uid, name, unit, perMonth }) => ({ uid, name, unit, perMonth })),
    projects: app.store.all('SELECT uid, name FROM projects WHERE merged_into IS NULL ORDER BY name'),
    current, detail, history };
}

export function changePlan(app, body) {
  return app.store.write(() => {
    const { kind } = body;
    const day = dayOf(app.now());
    if (kind === 'scenario') {
      scenario(body.input);
      const project = body.project || '';
      if (project) findProject(app, project);
      const id = app.store.newId('sim');
      const name = needText(body.name, 'name', 'A scenario name', 60);
      putRecord(app, kind, id, { id, name, day, project, input: body.input });
      return { id };
    }
    if (kind === 'review') {
      const e = opportunities(app).active.find((r) => r.uid === body.expense);
      if (!e) throw new UserError('Choose an active subscription.');
      const reason = oneOf(Object.keys(reasons).slice(2), body.reason, 'reason');
      const evidence = needText(body.evidence, 'evidence', 'Evidence', 300);
      const quote = decimal(body.quote, 'replacement price');
      const annual = reason === 'annual' ? quote : quote * 12n;
      if (annual >= e.perYear) throw new UserError('This offer has no savings at the current price.');
      putRecord(app, kind, e.uid, { expense: e.uid, evidence, unit: e.unit, quote, reason, day });
    } else if (kind === 'verify') {
      const action = readRecord(app, 'action', body.id);
      if (action?.state !== 'implemented') throw new UserError('Mark the change implemented before verifying it.');
      const actual = decimal(body.actual, 'actual monthly cost');
      const note = needText(body.note, 'note', 'Evidence of the new cost');
      putRecord(app, 'action', body.id, { ...action, actual, note, checked: day });
    } else if (kind === 'action') {
      const state = oneOf(['dismissed', 'snoozed', 'implemented', 'reopen'], body.state, 'state');
      const idea = opportunities(app).ideas.find((r) => r.id === body.id);
      if (!idea && !(state === 'reopen' && readRecord(app, kind, body.id))) throw new UserError('That suggestion changed. Refresh the list.');
      putRecord(app, kind, body.id, state === 'reopen' ? null : { ...idea, day, state, until: state === 'snoozed' ? addDays(day, 30) : null });
    } else if (kind === 'usage') {
      const project = body.project || '';
      if (project) findProject(app, project);
      const currency = needCurrency(body.currency);
      const month = body.month;
      if (!isDay(`${month}-01`) || month > monthOf(day)) throw new UserError('Choose this month or an earlier month.');
      const measure = oneOf(['request', 'generation', 'document', 'transaction'], body.measure, 'measure');
      const basis = oneOf(['manual', 'ledger'], body.basis, 'basis');
      const cost = basis === 'ledger' ? baseline(app, { project, currency, month }).cost : decimal(body.cost, 'cost');
      if (cost === null || cost < 0n) throw new UserError('Choose a complete period with a recorded cost or enter the cost manually.');
      const text = body.text;
      const { sales, profit, margin, active, perUnit } = customers(parseUsage(text), cost);
      const summary = { sales, cost, profit, margin, active, perUnit };
      const id = [currency, project, month].join('/');
      if (readRecord(app, kind, id)) throw new UserError('Remove the previous allocation before replacing it.');
      putRecord(app, kind, id, { id, day, text, month, currency, project, basis, measure, cost, summary });
    } else if (kind === 'remove') {
      const group = oneOf(['scenario', 'usage', 'review'], body.group, 'group');
      putRecord(app, group, body.id, null);
    } else throw new UserError('Choose a planning action.');
    return { ok: true };
  });
}
