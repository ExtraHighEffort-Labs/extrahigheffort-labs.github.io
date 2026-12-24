// Railway: what every project used on every day, at the prices Railway publishes.
//
// Railway has no cost report. Its own command line tool shows cost by multiplying measured usage
// by the list prices, and CostWire does the same sum, so every amount here is an estimate.

import { addDays, countDays, maxDay } from '../engine/days.mjs';
import { AmountError, parseAmount, scale } from '../engine/money.mjs';
import { ProviderError, optional } from '../sync/http.mjs';
import { byDays, extras, isTooMuch, joined, readParts, singleDays } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://backboard.railway.com/graphql/v2';
const TOKENS_PAGE = 'https://railway.com/account/tokens';
const HISTORY = 90; // Railway keeps usage for the last 90 days
const DAYS_AT_ONCE = 7; // each day is a question of its own, sent together to save requests
const MAX_PAGES = 10;

// Prices per minute come from a month of 30 days: 43,200 minutes.
const METERS = {
  __proto__: null,
  CPU_USAGE: { item: 'CPU', price: [20, 43_200], measure: 'vCPU minutes' }, // $20 for a vCPU, per month
  MEMORY_USAGE_GB: { item: 'Memory', price: [10, 43_200], measure: 'GB minutes' }, // $10 for a GB, per month
  DISK_USAGE_GB: { item: 'Volume storage', price: [15, 4_320_000], measure: 'GB minutes' }, // $0.15 for a GB, per month
  BACKUP_USAGE_GB: { item: 'Volume backups', price: [15, 4_320_000], measure: 'GB minutes' }, // the same as volumes
  NETWORK_TX_GB: { item: 'Network egress', price: [5, 100], measure: 'GB' }, // $0.05 for a GB
};
const INCLUDED = { __proto__: null, FREE: 5, HOBBY: 5, PRO: 20 }; // dollars of usage covered by the plan, per billing period
const TRIAL = 5; // dollars, once, for the first 30 days

// People name environments themselves. Only names that leave no doubt are used.
const ENVIRONMENTS = { __proto__: null, production: 'production', prod: 'production', staging: 'staging', development: 'development', dev: 'development' };

const PROJECTS = `query Projects($workspace: String!, $after: String) {
  projects(workspaceId: $workspace, includeDeleted: true, first: 500, after: $after) {
    edges { node { id name environments(isEphemeral: false) { edges { node { id name } } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const isRefused = (error) => /not authorized/i.test(error?.message ?? '');

/**
 * Ask a question. Railway answers 200 even when it refuses, with the reason in `errors`. The same
 * code stands for a refusal and for trouble on its side, and only the message tells them apart.
 */
async function ask(ctx, label, query, variables) {
  const { token } = ctx.credentials;
  const again = (json) => json?.errors?.[0]?.extensions?.code === 'INTERNAL_SERVER_ERROR' && !isRefused(json.errors[0]);
  const answer = await ctx.http.json(API, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { query, variables }, label: `Railway ${label}`, again });
  if (answer?.errors?.length) {
    const said = ctx.http.say(answer.errors[0].message ?? 'an error without a message');
    throw new ProviderError(`Railway ${label}: ${said}`, { kind: isRefused(answer.errors[0]) ? 'permission' : 'rejected', status: 200, detail: said });
  }
  if (!answer?.data) throw new ProviderError(`Railway ${label}: the answer has no data`, { kind: 'bad_response' });
  return answer.data;
}

/** The workspace to read. When the token can see several, only the user can say which one. */
async function readWorkspace(ctx) {
  const { apiToken } = await ask(ctx, 'workspaces', 'query Workspaces { apiToken { workspaces { id name } } }');
  const all = apiToken.workspaces;
  const wanted = ctx.options.workspace;
  const found = wanted ? all.filter((w) => w.id === wanted || w.name === wanted) : all;
  if (found.length === 1) return found[0];
  const names = all.map((w) => w.name).join(', ');
  const problem = !all.length ? 'This token cannot see any workspace.'
    : !found.length ? `This token cannot see a workspace called "${wanted}". It can see: ${names}.`
      : wanted ? `Several workspaces are called "${wanted}". Enter the id of the one you want.`
        : `This token can see several workspaces: ${names}. Enter the one you want under Workspace.`;
  throw new ProviderError(problem, { kind: 'rejected' });
}

/** What each project and environment used on each day, one list per day. */
async function readUsage(ctx, workspace, days) {
  const questions = days.map((day, i) => `d${i}: usage(workspaceId: $workspace, measurements: [${Object.keys(METERS).join(', ')}], groupBy: [PROJECT_ID, ENVIRONMENT_ID], startDate: "${day}T00:00:00Z", endDate: "${addDays(day, 1)}T00:00:00Z", includeDeleted: true) { measurement value tags { projectId environmentId } }`);
  const answer = await ask(ctx, 'usage', `query Usage($workspace: String!) {\n  ${questions.join('\n  ')}\n}`, { workspace });
  return days.map((day, i) => {
    if (!Array.isArray(answer[`d${i}`])) throw new ProviderError(`Railway usage: ${day} is missing from the answer`, { kind: 'bad_response' });
    return { day, usage: answer[`d${i}`] };
  });
}

/** Usage at the list price. What cannot be read goes on as it is: the contract rejects it. */
function priced({ measurement, value }) {
  try {
    return scale(parseAmount(value), ...METERS[measurement].price);
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return value;
  }
}

/** Names of projects by id, and what kind of environment each environment is. */
async function readNames(ctx, gaps, workspace) {
  const projects = new Map();
  const environments = new Map();
  let after = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await ask(ctx, 'projects', PROJECTS, { workspace, after });
    for (const { node } of answer.projects.edges) {
      projects.set(node.id, node.name);
      for (const { node: e } of node.environments.edges) environments.set(e.id, ENVIRONMENTS[e.name.toLowerCase()]);
    }
    if (!answer.projects.pageInfo.hasNextPage) return { projects, environments };
    after = answer.projects.pageInfo.endCursor;
  }
  gaps.push({ what: 'some project names', why: 'This workspace has more than 5,000 projects.', minor: true });
  return { projects, environments };
}

/** What the plan includes and the limit you set. Railway stops your apps when they reach the limit. */
async function readLimits(ctx, id) {
  const { workspace } = await ask(ctx, 'usage limits', 'query Limits($workspace: String!) { workspace(workspaceId: $workspace) { plan customer { isTrialing isPrepaying currentUsage billingPeriod { end } usageLimit { hardLimit } spendCommitment { minSpendAmountCents } } } }', { workspace: id });
  const { plan, customer: { isTrialing, isPrepaying, currentUsage: used, billingPeriod, usageLimit, spendCommitment: committed } } = workspace;
  const period = { unit: 'USD', period: 'billing period', resetsAt: billingPeriod.end };
  // Paying ahead for Hobby is an old way to pay. Railway stops everything when that money is gone,
  // and does not say in which unit it gives what is left, so what happens past the included part is
  // not known.
  const after = plan === 'FREE' ? 'stops' : isPrepaying ? undefined : 'billed';
  // Who has promised to spend some amount pays that much in any case, so usage up to it adds nothing.
  const covered = committed ? { label: 'Committed spend', limit: committed.minSpendAmountCents / 100 } : { label: 'Usage included in the plan', limit: INCLUDED[plan] };
  return [
    isTrialing
      ? { id: 'trial_credit', label: 'Trial credit', used, limit: TRIAL, unit: 'USD', after: 'stops' }
      : { id: 'included_usage', ...covered, used, ...period, after },
    { id: 'usage_limit', label: 'Usage limit', used, limit: usageLimit?.hardLimit, ...period, spend: true, after: 'stops' }, // whole dollars
  ];
}

/** The Railway Agent has a limit of its own, in cents. Its cost is shown next to it, or said without one. */
async function readAgentLimit(ctx, gaps, id) {
  const { agentUsage: agent } = await ask(ctx, 'agent limit', 'query Agent($workspace: String!) { agentUsage(workspaceId: $workspace) { totalUsedCents hardLimitCents billingPeriodEnd } }', { workspace: id });
  if (!agent.totalUsedCents) return [];
  if (!(agent.hardLimitCents > 0)) {
    gaps.push({ what: 'the Railway Agent', why: `It cost $${(agent.totalUsedCents / 100).toFixed(2)} this billing period, which is not in the amounts here.` });
    return [];
  }
  return [{ id: 'agent_limit', label: 'Railway Agent limit', used: agent.totalUsedCents / 100, limit: agent.hardLimitCents / 100, unit: 'USD', period: 'billing period', resetsAt: agent.billingPeriodEnd, spend: true, covers: 'the Railway Agent', after: 'stops' }];
}

export default defineProvider({
  id: 'railway',
  name: 'Railway',
  category: 'hosting',
  billing: 'postpaid',
  hosts: ['backboard.railway.com'],
  credential: {
    type: 'Workspace token',
    fields: [{ name: 'token', label: 'Workspace token', env: 'RAILWAY_BILLING_TOKEN' }],
    create: TOKENS_PAGE,
    revoke: TOKENS_PAGE,
    steps: [
      'Open the tokens page of your Railway account.',
      'Pick your workspace in the list. With "No workspace" the token would open every workspace you are in.',
      'Create the token and paste it here. A project token does not work: it cannot see usage.',
    ],
    needs: [{ permission: 'Workspace token', why: 'The narrowest token that reaches the usage of a workspace. Railway has no read-only or billing-only token that you can create and paste.' }],
    reads: ['Daily usage per project and environment', 'Project and environment names', 'Plan, usage limits and what is used of them', 'Workspace name and id'],
    power: 'full',
    warning: 'Railway has no read-only token that you can create and paste. Anyone who has this one can read your secrets, deploy code, delete projects and run up a bill in the whole workspace.',
  },
  options: [{
    name: 'workspace',
    label: 'Workspace',
    env: 'RAILWAY_BILLING_WORKSPACE',
    placeholder: 'Name or id',
    help: 'Only needed when the token can see more than one workspace.',
  }],
  can: { spend: 'estimated', splitBy: ['project', 'environment', 'resource'], balance: false, quota: true, historyDays: HISTORY, identity: true, counts: ['vCPU minutes', 'GB minutes', 'GB'] },
  limits: [
    'Railway reports usage, not cost. CostWire multiplies it by the published prices, so prices agreed with Railway are not taken into account.',
    'Your plan fee is not included. It covers the first $5 (Hobby) or $20 (Pro) of usage, so in a quiet month you pay the fee and not the smaller amount shown here. On the Free plan and in the trial you pay nothing. With committed spend you pay at least the amount of your tier.',
    'Storage buckets, the Railway Agent, domain names bought through Railway, support plans and tax are missing. Sandboxes and cloud agents cost twice as much per minute, so they are counted too low or not at all.',
    'Credits and your credit balance are not shown: Railway does not document in which unit it reports them.',
    'Railway keeps usage for 90 days, and does not say how late it can arrive.',
  ],
  // The delay is not published. One extra day is a margin, not a figure from Railway.
  timing: { settleHours: 24, firstDays: HISTORY, refreshDays: 7, perSecond: 10 },
  checkedOn: '2026-12-23',
  docs: [
    'https://docs.railway.com/integrations/api',
    'https://docs.railway.com/pricing/plans',
    'https://docs.railway.com/pricing/understanding-your-bill',
    'https://docs.railway.com/pricing/cost-control',
    'https://docs.railway.com/pricing/free-plan',
    'https://docs.railway.com/pricing/committed-spend',
    'https://docs.railway.com/networking/domains/railway-domains',
    'https://docs.railway.com/enterprise/access-groups',
    'https://docs.railway.com/cli/usage',
    'https://github.com/railwayapp/cli/blob/master/src/commands/usage.rs',
  ],

  async check(ctx) {
    const workspace = await readWorkspace(ctx);
    await readUsage(ctx, workspace.id, [ctx.range.to]);
    return { identity: { id: workspace.id, label: workspace.name } };
  },

  async sync(ctx) {
    const { to } = ctx.range;
    const from = maxDay(ctx.range.from, addDays(to, 1 - HISTORY));
    const gaps = from > ctx.range.from ? [{ what: `usage before ${from}`, why: 'Railway keeps usage for 90 days.' }] : [];
    const workspace = await readWorkspace(ctx);
    // One day that Railway cannot answer for fails the whole question, so its days are then asked for one by one.
    const { parts, gaps: missing, unread } = await readParts({ range: { from, to }, older: ctx.older }, {
      split: byDays(DAYS_AT_ONCE), cut: singleDays, tooMuch: isTooMuch,
      read: (part) => readUsage(ctx, workspace.id, Array.from({ length: countDays(part.from, part.to) }, (_, i) => addDays(part.from, i))),
    });
    gaps.push(...missing);

    // Names tell staging from production, so they decide where the money goes. When Railway has
    // trouble with them, this waits for the next sync: the cost would move to another project.
    const names = await optional(() => readNames(ctx, gaps, workspace.id));
    if (!names) gaps.push({ what: 'project names', why: 'Railway does not let this token read them.', minor: true });

    // Staging is kept apart from production. Pull request environments come and go, so they are
    // counted with the project itself, like any environment whose name says nothing.
    const sourceOf = ({ projectId, environmentId }) => {
      if (!projectId) return null;
      const environment = names?.environments.get(environmentId);
      return { kind: 'project', id: environment ? `${projectId}:${environment}` : projectId, name: names?.projects.get(projectId), environment };
    };
    const entries = parts.flatMap((part) => part.answer).flatMap(({ day, usage }) => usage.map((u) => ({
      day, source: sourceOf(u.tags), item: METERS[u.measurement].item, amount: priced(u), unit: 'USD', class: 'estimated', quantity: u.value, measure: METERS[u.measurement].measure,
    })));

    const extra = extras(gaps, (err) => (err.kind === 'permission' ? 'Railway does not let this token read them.' : null));
    const limits = [
      ...await extra('usage limits', () => readLimits(ctx, workspace.id)) ?? [],
      ...await extra('usage of the Railway Agent', () => readAgentLimit(ctx, gaps, workspace.id)) ?? [],
    ];
    return {
      identity: { id: workspace.id, label: workspace.name },
      sources: entries.filter((e) => e.source && e.amount !== 0n).map((e) => e.source),
      entries,
      covered: joined(parts),
      unread,
      quotas: limits, // one that is not set has no limit, and the contract leaves it out
      gaps,
    };
  },

  explain(err) {
    if (err.kind !== 'auth' && err.kind !== 'permission') return null;
    return 'Railway did not accept this token. CostWire needs a workspace token (or an account token). A project token cannot read usage.';
  },
});
