// AWS. Cost Explorer reports what each account of an organization spent, per day and service. AWS
// charges $0.01 for every page of an answer, so a sync asks for two reports and nothing else.

import { createHash, createHmac } from '../../node/crypto.js';
import { addDays, diffDays } from '../engine/days.mjs';
import { isRefusal, isTrouble, ProviderError } from '../sync/http.mjs';
import { around, inWords, joined, LATER, LONG_ENOUGH, nextTime } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const REGION = 'us-east-1'; // the only one Cost Explorer has. It covers the costs of all regions.
const COSTS = 'https://ce.us-east-1.amazonaws.com/';
const STS = 'https://sts.us-east-1.amazonaws.com/';
const SIGN_IN = 'AWS sign-in';
const MAX_PAGES = 40; // in one sync
const SURE = 0.75; // of the pages that are left: some days have more lines than others
const POLICY = '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"ce:GetCostAndUsage","Resource":"*"}]}';

/**
 * Headers for a request, with its signature (AWS Signature Version 4). The secret key signs the
 * request and is never sent. Header names must be lower case. The empty third line of the signed
 * text is the query string, which no request here has. Exported to test it on AWS's own examples.
 */
export function signed({ accessKeyId, secretAccessKey }, now, service, { method = 'POST', url, headers, body = '' }) {
  const sha256 = (text) => createHash('sha256').update(text).digest('hex');
  const hmac = (key, text) => createHmac('sha256', key).update(text).digest();
  const { host, pathname } = new URL(url);
  const time = now.toISOString().replace(/[-:]|\.\d+/g, ''); // 20261222T150000Z
  const day = time.slice(0, 8);
  const all = { ...headers, host, 'x-amz-date': time };
  const names = Object.keys(all).sort();
  const list = names.join(';');
  const request = [method, pathname, '', ...names.map((name) => `${name}:${all[name]}`), '', list, sha256(body)].join('\n');
  const scope = `${day}/${REGION}/${service}/aws4_request`;
  let key = `AWS4${secretAccessKey}`;
  for (const part of [day, REGION, service, 'aws4_request']) key = hmac(key, part);
  const signature = hmac(key, `AWS4-HMAC-SHA256\n${time}\n${scope}\n${sha256(request)}`).toString('hex');
  return { ...headers, 'x-amz-date': time, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${list}, Signature=${signature}` };
}

const isBusy = (body) => /^Throttling/.test(body?.code);

// Whose key this is. The call is free and needs no permission, so a key that AWS does not accept
// fails here, before a request that costs money.
async function whoAmI({ http, credentials, now }) {
  const body = 'Action=GetCallerIdentity&Version=2011-06-15';
  const headers = signed(credentials, now, 'sts', { url: STS, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const answer = await http.text(STS, { method: 'POST', headers: { ...headers, accept: 'text/xml' }, body, again: isBusy, label: SIGN_IN });
  const account = /<Account>(\d+)<\/Account>/.exec(answer)?.[1];
  if (!account) throw new ProviderError(`${SIGN_IN}: the answer does not say which account this is`, { kind: 'bad_response' });
  return { account, root: answer.includes(`arn:aws:iam::${account}:root`) };
}

const daysIn = (from, to) => diffDays(from, to) + 1;

/**
 * One report: cost per day for each pair of `groups`. `next()` pays for a page. The first one has
 * the oldest days, and a page can end in the middle of a day.
 */
function openReport({ http, credentials, now }, { from, to }, { groups, filter }) {
  let token;
  const report = {
    lines: [],
    names: new Map(),
    pages: 0,
    begun: 0, // days that are on the pages so far
    whole: 0, // those of them that no later page adds to
    done: false,
    async next() {
      const body = JSON.stringify({
        TimePeriod: { Start: from, End: addDays(to, 1) }, // the end is not included
        Granularity: 'DAILY',
        Metrics: ['UnblendedCost'], // not UsageQuantity: for a whole service AWS adds up hours and GB
        GroupBy: groups,
        Filter: filter,
        NextPageToken: token,
      });
      const headers = signed(credentials, now, 'ce', { url: COSTS, headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSInsightsIndexService.GetCostAndUsage' }, body });
      // Asked once: a second try would be a second charge.
      const page = await http.json(COSTS, { method: 'POST', headers, body, label: 'AWS costs', retry: false });
      for (const { TimePeriod, Groups } of page.ResultsByTime) {
        report.begun = daysIn(from, TimePeriod.Start);
        for (const { Keys: [owner, name], Metrics } of Groups ?? []) {
          const { Amount: amount, Unit: unit } = Metrics?.UnblendedCost ?? {};
          report.lines.push({ day: TimePeriod.Start, owner, name, amount, unit });
        }
      }
      for (const { Value, Attributes } of page.DimensionValueAttributes ?? []) report.names.set(Value, Attributes?.description);
      token = page.NextPageToken;
      report.pages++;
      report.done = !token;
      if (report.done) report.begun = daysIn(from, to);
      report.whole = report.done ? report.begun : Math.max(0, report.begun - 1);
    },
  };
  return report;
}

/**
 * Both reports, for the days of this sync and then for those an earlier one left over.
 *
 * Nearly always each of them is a single page. When all days together would take more pages than a
 * sync may pay for, the newest ones are asked for by themselves, as many as will fit, and after them
 * the ones before. What is left then is for the next sync.
 */
async function readDays(ctx, questions) {
  const stopAt = Date.now() + LONG_ENOUGH;
  const todo = ctx.older ? [ctx.older, ctx.range] : [ctx.range]; // the last one comes first
  const parts = [];
  let left = MAX_PAGES;
  let pace = 0; // pages a day takes, both reports together
  let why = LATER;
  while (todo.length && left >= Math.max(questions.length, pace) && Date.now() < stopAt && why === LATER) {
    let { from, to } = todo.pop();
    const most = pace ? Math.max(1, Math.floor((left * SURE) / pace)) : Infinity;
    if (most < daysIn(from, to)) {
      const start = addDays(to, 1 - most);
      todo.push({ from, to: addDays(start, -1) });
      from = start;
    }

    const days = daysIn(from, to);
    const reports = questions.map((question) => openReport(ctx, { from, to }, question));
    const whole = () => Math.min(...reports.map((r) => r.whole));
    const paceOf = (r) => r.pages / Math.max(1, r.begun);
    for (;;) {
      const open = reports.filter((r) => !r.done);
      const needed = open.reduce((sum, r) => sum + Math.max(1, (days - r.begun) * paceOf(r)), 0);
      if (!open.length || needed > left || Date.now() > stopAt) break;
      left--;
      try {
        // The one that is behind, because only a day that both have is of use.
        await open.reduce((a, b) => (b.begun < a.begun ? b : a)).next();
      } catch (err) {
        if (!(isTrouble(err) || isRefusal(err)) || !(parts.length || whole())) throw err;
        why = nextTime(err);
        break;
      }
    }
    pace = reports.reduce((sum, r) => sum + paceOf(r), 0);
    if (whole()) parts.push({ from, to: addDays(from, whole() - 1), reports });
    if (whole() < days) todo.push({ from: addDays(from, whole()), to });
  }
  return { parts, unread: around(todo), gaps: todo.length ? [{ what: `costs ${inWords(todo)}`, why }] : [] };
}

// Charge types that are usage. The first report splits them by service. The second one has every
// type, and only the others are taken from it. So each charge counts once, also if its type is new.
const USAGE = ['Usage', 'DiscountedUsage', 'SavingsPlanCoveredUsage'];

// The other types, sorted by name, because AWS documents two lists of them that do not match.
const KINDS = [
  [/tax/i, 'tax'],
  [/credit/i, 'credit'],
  [/refund/i, 'refund'],
  [/negation|discount/i, 'discount'], // Savings Plan negation takes covered usage off again
  [/^fee$|^other$|upfront/i, 'purchase'], // paid once, so the forecast does not expect it again
  [/fee|recurring|support|subscription/i, 'fee'],
];
const kindOf = (type) => KINDS.find(([words]) => words.test(type))?.[1] ?? 'adjustment';

// As Cost Explorer shows them: SavingsPlanRecurringFee is "Savings Plan Recurring Fee" there.
const TITLES = { __proto__: null, Recurring: 'Recurring reservation fee', RIFee: 'Recurring reservation fee', Upfront: 'Upfront reservation fee', Fee: 'Upfront fee', Other: 'Other subscription charges' };
const titleOf = (type) => TITLES[type] ?? type.replace(/([a-z])([A-Z])/g, '$1 $2');

export default defineProvider({
  id: 'aws',
  name: 'AWS',
  category: 'cloud',
  billing: 'postpaid',
  hosts: ['ce.us-east-1.amazonaws.com', 'sts.us-east-1.amazonaws.com'],
  credential: {
    type: 'Access key of an IAM user',
    // Not AWS_ACCESS_KEY_ID: CostWire connects keys it finds in the environment by itself, and
    // that one is often an administrator's. Reading AWS costs money, so it has to be on purpose.
    fields: [
      { name: 'accessKeyId', label: 'Access key ID', env: 'AWS_COST_ACCESS_KEY_ID', placeholder: 'AKIA…' },
      { name: 'secretAccessKey', label: 'Secret access key', env: 'AWS_COST_SECRET_ACCESS_KEY' },
    ],
    create: 'https://console.aws.amazon.com/iam/',
    revoke: 'https://console.aws.amazon.com/iam/',
    steps: [
      'In the Billing and Cost Management console, open Cost Explorer once. The first time, AWS needs a day to prepare this month and a few more for older ones. Wait for that.',
      'In IAM → Users, create a user for CostWire, without access to the console.',
      `On that user, choose Add permissions → Create inline policy → JSON, and paste ${POLICY}`,
      'On its Security credentials tab, choose Create access key → Other, and paste both values here.',
    ],
    needs: [{ permission: 'ce:GetCostAndUsage', why: 'To read costs per day. It is the only permission CostWire uses.' }],
    reads: ['Daily costs, taxes, credits and refunds per account and service', 'Names of the accounts in your organization'],
    power: 'limited',
    warning: 'With this one permission, anyone who has the key can read your AWS costs, and every request they make adds $0.01 to your bill.',
    looksLike: (text) => /^AKIA[A-Z0-9]{16}$/.test(text),
    problem: ({ accessKeyId }) => {
      if (accessKeyId.startsWith('ASIA')) return 'This is a temporary key, which stops working after some hours. Create an access key for an IAM user.';
      if (!accessKeyId.startsWith('AKIA')) return 'This is not an access key ID, which starts with AKIA. The secret access key goes in the second field.';
      return null;
    },
  },
  options: [
    { name: 'tag', label: 'Split by tag', env: 'AWS_COST_TAG', placeholder: 'app', help: 'Optional. The name of a cost allocation tag, with the same capital letters. Costs are then split by its values and not by account. For a tag on an account, write accountTag/name, for a user attribute userAttribute/name, and for the tag of an IAM user or role iamPrincipal/name.' },
  ],
  can: { spend: 'reported', splitBy: ['account', 'tag', 'service'], balance: false, quota: false, historyDays: 390, identity: true },
  limits: [
    'Figures are about a day behind. AWS marks recent ones as estimates and can still change them.',
    'Taxes, credits, refunds and fees are shown per account, not per service.',
    'Tax may be missing: AWS says its own charts show tax by month only, and CostWire reads costs by day.',
    'An upfront payment for a reservation or Savings Plan counts in full on the day you made it.',
    'What AWS lists as one service is not split any further. Amazon Bedrock can appear under several names, some of them for a single model. Add them up to see all of it.',
    'In an organization, a key of the management account shows all accounts, and a key of a member account only that one. Connect one or the other, or costs count twice.',
    'If your account joins or leaves an organization, AWS stops showing it the costs from before that day. The last weeks can then drop to zero here.',
  ],
  // AWS updates costs at least once a day and keeps the 13 months before this one. It marks days as
  // `Estimated` until their month is closed. Nothing here can hold that, so the limits say it, and
  // 45 days are read again: enough for the whole month before, when its bill is made. Syncs are
  // 20 hours apart, so a daily one is never skipped. A slow answer gets time, because asking
  // again is a second charge.
  timing: { settleHours: 48, lagHours: 24, firstDays: 390, refreshDays: 45, minMinutes: 1200, timeoutMs: 60_000 },
  charges: 'AWS charges $0.01 for each page of costs. A sync normally reads two, so one sync a day adds about $0.60 a month to your AWS bill. The first sync and large organizations can need more, but never more than 40 ($0.40). Checking a key is free.',
  checkedOn: '2026-12-22',
  docs: [
    'https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_GetCostAndUsage.html',
    'https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_GetDimensionValues.html',
    'https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/manage-cost-categories.html',
    'https://docs.aws.amazon.com/cost-management/latest/userguide/ce-filtering.html',
    'https://docs.aws.amazon.com/cost-management/latest/userguide/ce-modify.html',
    'https://docs.aws.amazon.com/cost-management/latest/userguide/ce-api-best-practices.html',
    'https://docs.aws.amazon.com/cost-management/latest/userguide/ce-enable.html',
    'https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/activating-tags.html',
    'https://aws.amazon.com/aws-cost-management/aws-cost-explorer/pricing/',
    'https://docs.aws.amazon.com/cost-management/latest/userguide/ce-access.html',
    'https://docs.aws.amazon.com/STS/latest/APIReference/API_GetCallerIdentity.html',
    'https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction.html',
    'https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html',
  ],

  explain(err) {
    if (err.message.startsWith(SIGN_IN)) {
      if (isBusy(err.body)) return 'AWS is getting too many requests from this account. Try again in a few minutes.';
      return [400, 401, 403].includes(err.status) ? 'AWS does not accept this key. Check that both values belong to the same key, that the key is still active, and that the clock on this computer is right.' : null;
    }
    // The type can come with more around it: "namespace#AccessDeniedException:address".
    const type = String(err.body?.__type ?? '').split(':')[0].split('#').at(-1);
    if (err.kind === 'auth' || err.kind === 'permission' || type === 'AccessDeniedException') {
      return 'AWS accepts this key but does not let it read costs. Check that its user has a policy that allows ce:GetCostAndUsage, that Cost Explorer was opened once in this account, and, for a member of an organization, that the management account allows it to see costs.';
    }
    if (type === 'DataUnavailableException') return 'AWS has no cost data ready for this account. If you turned on Cost Explorer in the last few days, give it more time.';
    if (type === 'LimitExceededException' || type === 'ThrottlingException') return 'AWS is getting too many Cost Explorer requests from this account. Try again in a few minutes.';
    return err.body?.Message ? `AWS costs: ${err.body.Message}` : null;
  },

  // Whether the key may read costs would take a paid request, so the first sync finds that out.
  async check(ctx) {
    const { account, root } = await whoAmI(ctx);
    return { identity: { id: account }, warnings: root ? ['This key belongs to the root user, so it can do anything in your AWS account. Delete it, and use the key of an IAM user that can only read costs.'] : [] };
  },

  // One request after the other: if the first is refused, the second is not paid for.
  async sync(ctx) {
    const { account } = await whoAmI(ctx);
    const { tag } = ctx.options;
    const by = tag ? { Type: 'TAG', Key: tag } : { Type: 'DIMENSION', Key: 'LINKED_ACCOUNT' };
    const { parts, gaps, unread } = await readDays(ctx, [
      { groups: [by, { Type: 'DIMENSION', Key: 'SERVICE' }], filter: { Dimensions: { Key: 'RECORD_TYPE', Values: USAGE } } },
      { groups: [by, { Type: 'DIMENSION', Key: 'RECORD_TYPE' }] },
    ]);

    const names = new Map(parts.flatMap(({ reports }) => reports.flatMap((r) => [...r.names])));
    const sources = new Map();
    const entry = ({ day, owner, amount, unit }, item, kind) => {
      const id = tag ? owner.slice(tag.length + 1) : owner; // "app$harbor", and "app$" without the tag
      if (id && !sources.has(id)) sources.set(id, { kind: tag ? 'tag' : 'account', id, name: names.get(id) });
      return { day, source: sources.get(id) ?? null, item, amount, unit, kind };
    };
    const entries = parts.flatMap(({ to, reports: [usage, all] }) => [
      ...usage.lines.filter((line) => line.day <= to).map((line) => entry(line, line.name, 'usage')),
      ...all.lines.filter((line) => line.day <= to && !USAGE.includes(line.name)).map((line) => entry(line, titleOf(line.name), kindOf(line.name))),
    ]);

    if (tag && entries.length && !sources.size) {
      gaps.push({ what: 'the split by tag', why: `No cost has the tag “${tag}”. Check its spelling, and that it is active under Cost allocation tags. A new tag can take a day or two.`, minor: true });
    }
    return {
      identity: { id: account, label: names.get(account) },
      sources: [...sources.values()],
      entries,
      covered: joined(parts),
      gaps,
      unread,
    };
  },
});
