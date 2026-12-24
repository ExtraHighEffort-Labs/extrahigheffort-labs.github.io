// Vercel: every charge of a team, per project, product and day, from its FOCUS billing report.
//
// Vercel's billing day starts at midnight in Los Angeles, which is 07:00 or 08:00 UTC. A day here
// is that day.

import { addDays, addMonths, monthStart, weekStart } from '../engine/days.mjs';
import { AmountError, parseAmount } from '../engine/money.mjs';
import { ProviderError, isTrouble, optional } from '../sync/http.mjs';
import { byDays, extras, joined, readParts, tookTooLong } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.vercel.com';
const TOKENS_PAGE = 'https://vercel.com/account/tokens';
const HISTORY = 365;
const WINDOW = 31; // one request may ask for a year, but that can be too much for one answer
const KINDS = { __proto__: null, Usage: 'usage', Purchase: 'fee', Tax: 'tax', Credit: 'credit', Adjustment: 'adjustment' }; // 'Purchase' is a flat fee, such as a seat
const PERIODS = { __proto__: null, daily: 'day', weekly: 'week', monthly: 'month', none: 'in total' };

const headers = ({ credentials }) => ({ authorization: `Bearer ${credentials.token}` });
const get = (ctx, path, label, query) => ctx.http.json(`${API}${path}`, { headers: headers(ctx), label: `Vercel ${label}`, query });

/** The team to read. Without one, Vercel takes the token's own team, or your default team. */
const teamQuery = ({ options: { team } }) => {
  if (!team) return {};
  return team.startsWith('team_') ? { teamId: team } : { slug: team };
};

const hourThere = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' });
const startOf = (day) => [7, 8].map((hour) => new Date(`${day}T0${hour}:00:00.000Z`)).find((at) => Number(hourThere.format(at)) === 0).toISOString();

/**
 * One charge as lines of the ledger: what it cost, and the part that credits paid. Together they
 * are `BilledCost`, the amount Vercel invoices. An amount that cannot be read is passed on as it
 * is, so it ends up in the list of rejected lines.
 */
function linesOf(charge, day) {
  if (charge.EffectiveCost === 0 && charge.BilledCost === 0) return []; // used, but free
  const project = charge.Tags?.ProjectId;
  const cost = {
    day,
    source: project ? { kind: 'project', id: project } : null,
    item: charge.ServiceName,
    kind: KINDS[charge.ChargeCategory] ?? 'usage',
    amount: charge.EffectiveCost,
    unit: charge.BillingCurrency,
    class: charge.x_CostAttribution ? 'allocated' : 'reported', // the organization's bill, divided by usage
  };
  try {
    const rest = parseAmount(charge.BilledCost) - parseAmount(charge.EffectiveCost);
    // Billed above what it costs is money paid ahead, for use that is covered later.
    return rest === 0n ? [cost] : [cost, { ...cost, kind: rest < 0n ? 'credit' : 'purchase', amount: rest }];
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return [{ ...cost, amount: err.value }];
  }
}

/** The charges of some days, the newest name of every project, and the team they name. */
async function readCharges(ctx, { from, to }) {
  const found = { entries: [], projects: new Map(), team: null };
  // Not further than now: Vercel does not say whether the end may lie in the future.
  const [start, end] = [startOf(from), [startOf(addDays(to, 1)), ctx.now.toISOString()].sort()[0]];
  if (start >= end) return found; // the day has begun in UTC, but not in Los Angeles
  const text = await ctx.http.text(`${API}/v1/billing/charges`, {
    headers: { ...headers(ctx), accept: 'application/jsonl' },
    label: 'Vercel charges',
    query: { from: start, to: end, ...teamQuery(ctx) },
    retry: (err) => !tookTooLong(err), // fewer days are quicker than the same ones again
  });

  for (const row of text.split('\n')) {
    if (!row.trim()) continue;
    const charge = parse(row);
    // An answer that breaks off or changes shape must not pass for days without charges.
    if (typeof charge?.ChargePeriodStart !== 'string') throw new ProviderError('Vercel charges: the answer is not a list of charges', { kind: 'bad_response' });
    const day = charge.ChargePeriodStart.slice(0, 10);
    if (day < from || day > to) continue;
    found.team ??= charge.SubAccountId ? { id: charge.SubAccountId, label: charge.SubAccountName } : null;
    const lines = linesOf(charge, day);
    found.entries.push(...lines);
    const project = charge.Tags?.ProjectId;
    const newer = found.projects.get(project)?.day > day; // its name then may be an old one
    if (project && lines.length && !newer) found.projects.set(project, { name: charge.Tags.ProjectName, day });
  }
  return found;
}

function parse(row) {
  try {
    return JSON.parse(row);
  } catch {
    return null;
  }
}

/** The teams of the owner of the token. Null when it may not list them, which a token for one team may not. */
const readTeams = (ctx) => optional(async () => (await get(ctx, '/v2/teams', 'teams', { limit: 100 }))?.teams ?? []);

/** Those the token opens. Vercel says little about the others. */
const openTo = (teams) => teams.filter((t) => !t.limited);

/**
 * The team an answer without charges is about, and why such an answer cannot count: days without
 * charges are only known once it is certain whose they are, and that there could have been any.
 */
function teamIn(teams, wanted) {
  if (!teams) return { identity: null, why: null };
  const [team, another] = wanted ? teams.filter((t) => t.id === wanted || t.slug === wanted) : openTo(teams);
  if (!wanted && (!team || another)) return { identity: null, why: 'Vercel sent none, and CostWire cannot tell for which team. Enter your team under Team.' };
  return {
    identity: team ? { id: team.id, label: team.name ?? team.slug } : null,
    why: team?.billing?.plan === 'hobby' ? 'Vercel has no usage charges to read for a team on Hobby.' : null,
  };
}

/** Spend limits on the AI Gateway that someone set, in dollars. They reset at midnight UTC. */
async function readBudgets(ctx, today, projects) {
  const answer = await get(ctx, '/ai-gateway/budgets/list', 'AI Gateway budgets', { includeDefaultCovered: false, ...teamQuery(ctx) });
  const next = { daily: addDays(today, 1), weekly: addDays(weekStart(today), 7), monthly: addMonths(monthStart(today), 1) };
  return (answer?.budgets ?? []).filter((b) => b.active && !b.archived).map((b) => ({
    id: `ai_gateway:${b.quotaEntityId}`,
    label: `AI Gateway budget, ${b.name ?? projects.get(b.scopeId)?.name ?? b.scopeType}`,
    used: b.currentSpend,
    limit: b.limitAmount,
    unit: 'USD',
    period: PERIODS[b.refreshPeriod],
    resetsAt: next[b.refreshPeriod] ? `${next[b.refreshPeriod]}T00:00:00.000Z` : null,
    spend: true,
    covers: 'the AI Gateway',
    after: b.scopeType === 'app' ? 'notice' : 'stops', // one for an app only counts, unless the team has switched on more
  }));
}

export default defineProvider({
  id: 'vercel',
  name: 'Vercel',
  category: 'hosting',
  billing: 'postpaid',
  hosts: ['api.vercel.com'],
  credential: {
    type: 'Access token',
    fields: [{ name: 'token', label: 'Access token', env: 'VERCEL_BILLING_TOKEN', placeholder: 'vcp_…' }],
    create: TOKENS_PAGE,
    revoke: TOKENS_PAGE,
    steps: [
      'A token can do whatever its owner can. For the weakest one, sign in as a team member with the Billing role: it is free, sees every project and cannot change them. A Pro team can have one such member. On Enterprise, use the Enterprise Viewer role instead. It can read charges and change nothing.',
      'Open the Account Tokens page and give the token a name.',
      'Under Scope, choose your team and then All Projects. A token for one project cannot read billing, and a Full Account token opens every team you are in.',
      'Choose an expiration, create the token and paste it here. Vercel shows it only once.',
    ],
    needs: [
      { permission: 'Scope: your team, All Projects', why: 'Charges are read for the whole team.' },
      { permission: 'Role: Billing', why: 'Vercel shows charges to the Billing role, and also to Owner, Member, Developer, Security and Enterprise Viewer.' },
    ],
    reads: ['Daily charges per project and product', 'Project names', 'Team name and id', 'AI Gateway budgets'],
    power: 'full',
    warning: 'Vercel has no read-only tokens, so anyone who has this one can do what its owner can: deploy code, read environment variables, delete projects and buy credits. With the Billing role they cannot touch your code, but they can buy credits on your card, change payment details and set a budget that pauses your sites.',
    looksLike: (text) => /^vcp_\w{20,}$/.test(text),
  },
  options: [{
    name: 'team',
    label: 'Team',
    env: 'VERCEL_BILLING_TEAM',
    placeholder: 'team_… or the team name from its address',
    help: 'Only needed for a Full Account token. Without it, Vercel reads your default team.',
  }],
  can: { spend: 'reported', splitBy: ['project', 'product'], balance: false, quota: true, historyDays: HISTORY, identity: true },
  limits: [
    'A day is Vercel\'s billing day, which starts at midnight in Los Angeles.',
    'Vercel does not say whether its report includes the monthly plan fee, tax, the credit that comes with Pro, Token Pass, domains, Marketplace products, or AI Gateway use paid from credits you bought. To find out, compare one full billing cycle with the invoice, not a calendar month. Vercel shows the dates under Settings, Billing.',
    'What a prepaid commitment covers is shown as a credit. To see what your apps used, look at the amount before credits.',
    'Vercel does not say how late charges arrive, so CostWire treats the last two days as unfinished.',
    'Invoices, Spend Management budgets and the Pro credit you have left are not in Vercel\'s public API. The balance of AI Gateway credits is, but it needs an AI Gateway key, so CostWire does not read it.',
    'Default budgets on the AI Gateway are not shown, although they stop requests too.',
    'Hobby teams have no usage charges to read. What you buy on Hobby, such as Token Pass or AI Gateway credits, is not shown.',
    'For a team in an organization with Enterprise teams, Vercel divides the bill of the organization by usage, and does not split the share of a team by project. What no single team used is only in the organization\'s own report, so it is missing here.',
  ],
  // The request limit is not published, so automatic syncs keep an hour between them.
  // Its days end eight hours after CostWire's.
  timing: { settleHours: 56, lagHours: 8, firstDays: HISTORY, minMinutes: 60, timeoutMs: 60_000 },
  checkedOn: '2026-12-23',
  docs: [
    'https://vercel.com/docs/rest-api/billing/list-focus-billing-charges',
    'https://vercel.com/docs/accounts/access-tokens',
    'https://vercel.com/docs/rbac/access-roles/team-level-roles',
    'https://vercel.com/docs/rest-api/sdk/ai-gateway/list-ai-gateway-budgets',
    'https://vercel.com/docs/ai-gateway/observability-and-spend/budgets',
    'https://vercel.com/docs/plans/pro-plan/billing',
    'https://vercel.com/docs/spend-management',
    'https://vercel.com/docs/rest-api/billing/purchase-credits',
    'https://vercel.com/docs/pricing/flex-commit',
  ],

  async check(ctx) {
    const { team } = ctx.options;
    const { team: named } = await readCharges(ctx, { from: addDays(ctx.range.to, -1), to: ctx.range.to });
    const teams = await readTeams(ctx).catch((err) => {
      if (!named || !isTrouble(err)) throw err;
      return null;
    });
    const { identity, why } = named ? { identity: named } : teamIn(teams, team);
    const several = team ? 0 : openTo(teams ?? []).length;
    if (several > 1) return { identity, warnings: [`This token opens ${several} teams, and CostWire reads ${identity?.label ?? 'your default one'}. To read another, enter it under Team.`] };
    return { identity, warnings: why ? [why] : [] };
  },

  async sync(ctx) {
    const { parts, gaps, unread } = await readParts(ctx, {
      what: 'charges',
      split: byDays(WINDOW),
      read: (part) => readCharges(ctx, part),
      atOnce: 1, // how many requests a minute a team may make is not published
      tooMuch: (err) => err.tooLarge || tookTooLong(err),
      refused: 'Vercel found no billing data for this team on these days.',
    });
    const projects = new Map(parts.flatMap(({ answer }) => [...answer.projects])); // the newest name comes last
    let identity = parts.findLast(({ answer }) => answer.team)?.answer.team;
    let covered = joined(parts);
    if (!identity) {
      const about = teamIn(await readTeams(ctx), ctx.options.team);
      identity = about.identity;
      if (about.why) {
        covered = [];
        gaps.push({ what: 'charges', why: about.why });
      }
    }
    const extra = extras(gaps, (err) => (err.status === 403 ? 'This token may not read them.' : null));
    const quotas = await extra('AI Gateway budgets', () => readBudgets(ctx, ctx.range.to, projects));
    return {
      identity,
      sources: [...projects].map(([id, { name }]) => ({ kind: 'project', id, name })),
      entries: parts.flatMap(({ answer }) => answer.entries),
      covered,
      unread,
      quotas: quotas ?? [],
      gaps,
    };
  },

  explain(err) {
    if (err.status === 401 || err.body?.error?.invalidToken) return 'Vercel did not accept this token. Check that you copied all of it, and that it has not expired.';
    if (err.status === 403) return 'This token may not read billing. It has to cover the whole team, and its owner needs the role Billing, Owner, Member, Developer, Security or Enterprise Viewer.';
    if (err.kind === 'not_found') return 'Vercel found no billing data for this team. Check that it is the right one. Hobby teams have no usage charges to read.';
    return null;
  },
});
