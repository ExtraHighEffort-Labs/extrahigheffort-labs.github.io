// Google Cloud, with the Gemini API in it. Google has no API that returns costs. It can write every
// cost line to a table in BigQuery, the Cloud Billing export. One query here adds up that table.

import { sign } from '../../node/crypto.js';
import { addDays, dayOf, maxDay, minDay } from '../engine/days.mjs';
import { isTrouble, ProviderError } from '../sync/http.mjs';
import { LATER, LONG_ENOUGH, nextTime, readParts } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const TOKEN = 'https://oauth2.googleapis.com/token';
const BIGQUERY = 'https://bigquery.googleapis.com/bigquery/v2/projects';
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform.read-only'; // the narrowest one that both of Google's lists accept for a query
const LABEL = 'Google billing export';

const PAGE = 10_000;
const MAX_PAGES = 20;
const WAIT_MS = 20_000; // how long Google may hold a request open while the query runs
const MAX_WAITS = 6; // a sync has three minutes in all
const MAX_TRIES = 4; // of a query that BigQuery could not finish
const LIMIT_GB = 10;
const FIRST_DAYS = 400;

const EXAMPLE = 'my-project.billing.gcp_billing_export_v1_010101_F0FFF0_61C528';
// The table name becomes part of the query, because BigQuery takes no parameter for one. So only
// the exact name Google gives an export gets through. Its last part is the billing account's id.
const TABLE = /^([a-z][a-z0-9-]{4,28}[a-z0-9])\.(\w{1,1024})\.(gcp_billing_export(?:_resource)?_v1_([0-9A-Z]{6})[-_]([0-9A-Z]{6})[-_]([0-9A-Z]{6}))$/;

function readOptions({ table, maxGb }) {
  const match = TABLE.exec(String(table ?? '').trim());
  if (!match) throw new ProviderError(`${LABEL}: the table must be written like ${EXAMPLE}`, { kind: 'rejected' });
  const gb = Number(maxGb || LIMIT_GB);
  if (!(gb >= 0.1)) throw new ProviderError(`${LABEL}: the most a sync may read must be a number of GB, like ${LIMIT_GB}`, { kind: 'rejected' });
  const [name, project, dataset, tableId, ...account] = match;
  return { name, project, dataset, tableId, account: account.join('-'), maxBytes: Math.round(gb * 1e9) };
}

// The key file as an object, or null. The parser's own message would quote the file, key included.
function readKey(text) {
  try {
    const file = JSON.parse(text);
    return file?.type === 'service_account' && file.private_key && file.client_email ? file : null;
  } catch {
    return null;
  }
}

// A service account signs a short claim with its private key and gets an access token for it.
async function signIn({ http, credentials, now }) {
  const file = readKey(credentials.key);
  if (!file) throw new ProviderError('Google sign-in: this is not the key file of a service account', { kind: 'auth' });
  http.hide(file.private_key);
  const iat = Math.floor(now.getTime() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claim = `${encode({ alg: 'RS256', typ: 'JWT', kid: file.private_key_id })}.${encode({ iss: file.client_email, scope: SCOPE, aud: TOKEN, iat, exp: iat + 3600 })}`;
  let signature;
  try {
    signature = sign('sha256', Buffer.from(claim), file.private_key).toString('base64url');
  } catch {
    throw new ProviderError('Google sign-in: the private key in this file cannot be read', { kind: 'auth' });
  }
  const assertion = `${claim}.${signature}`; // as good as the key for an hour
  http.hide(assertion);
  const answer = await http.json(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    label: 'Google sign-in',
  });
  const token = answer?.access_token;
  if (!token) throw new ProviderError('Google sign-in: the answer has no token', { kind: 'bad_response' });
  http.hide(token);
  return { authorization: `Bearer ${token}` };
}

// Google asks to try these again, although their status says that the request was wrong. A query that
// failed on the way answers the same however often its result is asked for: it has to be sent anew.
const reasonOf = (body) => body?.error?.errors?.[0]?.reason;
const BUSY = new Set(['rateLimitExceeded', 'apiLimitExceeded']);
const FAILED = new Set(['jobBackendError', 'jobInternalError', 'jobRateLimitExceeded', 'storageUnusable', 'streamingDataUnavailable', 'vortexDataUnavailable']);
const hasFailed = (err) => FAILED.has(reasonOf(err.body));
const again = (body) => BUSY.has(reasonOf(body)) || FAILED.has(reasonOf(body));

const readTable = ({ http }, headers, { project, dataset, tableId }) => http.json(`${BIGQUERY}/${project}/datasets/${dataset}/tables/${tableId}`, { headers, again, label: LABEL });

// The Gemini API and Vertex AI, by Google's own ids. They are split by SKU, which names the model.
const AI = "'AEFD-7695-64FA', 'C7E2-9256-1C43'";

// Days are Pacific, as on Google's own reports. A row holds its cost and a list of credits, so each
// row is unfolded into one line per amount. An empty amount stays apart: SUM would skip it unseen.
// A quantity is only given when all rows of the line have one, for the same SKU and in the same unit.
const USED = 'SAFE_CAST(t.usage.amount_in_pricing_units AS NUMERIC)';
const COUNTED = `,
  IF(COUNT(DISTINCT t.sku.id) = 1 AND COUNT(DISTINCT t.usage.pricing_unit) = 1 AND COUNT(t.usage.pricing_unit) = COUNT(*) AND COUNT(${USED}) = COUNT(*), SUM(${USED}), NULL) AS quantity,
  MAX(t.usage.pricing_unit) AS pricing_unit,
  IF(COUNT(DISTINCT t.sku.id) = 1, MAX(t.sku.id), NULL) AS sku_id`;
// Google writes them in the singular. Any other unit stays as it is.
const PLURAL = { __proto__: null, count: 'units', hour: 'hours' };
const query = (name, byLoadDay, counted) => `SELECT
  DATE(t.usage_start_time, 'US/Pacific') AS day,
  t.project.id AS project_id,
  MAX_BY(t.project.name, t.usage_start_time) AS project_name,
  t.service.description AS service_name,
  IF(t.service.id IN (${AI}), t.sku.description, NULL) AS sku_name,
  t.currency AS unit,
  line.kind AS line_kind,
  SUM(CAST(line.amount AS NUMERIC)) AS total${counted ? COUNTED : ''}
FROM \`${name}\` AS t, UNNEST(ARRAY_CONCAT(
  [STRUCT(t.cost_type AS kind, t.cost AS amount)],
  ARRAY(SELECT AS STRUCT CONCAT('credit:', IFNULL(c.type, '')) AS kind, c.amount AS amount FROM UNNEST(t.credits) AS c)
)) AS line
WHERE DATE(t.usage_start_time, 'US/Pacific') BETWEEN @from AND @to${byLoadDay ? `
  AND (_PARTITIONTIME >= TIMESTAMP_SUB(TIMESTAMP(@from), INTERVAL 1 DAY) OR _PARTITIONTIME IS NULL)` : ''}
GROUP BY day, project_id, service_name, sku_name, unit, line_kind, line.amount IS NULL
ORDER BY day DESC`;

function ask({ http, range }, headers, { name, project, maxBytes }, table, settings) {
  const day = (parameter, value) => ({ name: parameter, parameterType: { type: 'DATE' }, parameterValue: { value } });
  // A table split by the day its rows were written can skip the days before the range, which costs
  // less. By month it cannot: a row of the 20th would be in a part that is dated the 1st.
  const { type, field } = table?.timePartitioning ?? {};
  const byLoadDay = type === 'DAY' && !field;
  // More columns are more to read. They must not be what takes a sync over its limit, so they are only
  // asked for when both queries of a sync could read the whole table.
  const size = Number(table?.numBytes) + Number(table?.streamingBuffer?.estimatedBytes ?? 0);
  const counted = 2 * size <= maxBytes;
  return http.json(`${BIGQUERY}/${project}/queries`, {
    method: 'POST',
    headers,
    body: { query: query(name, byLoadDay, counted), useLegacySql: false, parameterMode: 'NAMED', queryParameters: [day('from', range.from), day('to', range.to)], ...settings },
    again,
    label: LABEL,
  });
}

// Credits that keep coming, which Google's own query examples call discounts too. What is left is
// PROMOTION: a free trial or a grant, which runs out.
const DISCOUNTS = new Set(['SUSTAINED_USAGE_DISCOUNT', 'DISCOUNT', 'SPENDING_BASED_DISCOUNT', 'COMMITTED_USAGE_DISCOUNT', 'COMMITTED_USAGE_DISCOUNT_DOLLAR_BASE', 'FEE_UTILIZATION_OFFSET', 'FREE_TIER', 'SUBSCRIPTION_BENEFIT', 'RESELLER_MARGIN']);

function kindOf(line) {
  if (line?.startsWith('credit:')) return DISCOUNTS.has(line.slice(7)) ? 'discount' : 'credit';
  if (line === 'tax') return 'tax';
  return !line || line === 'regular' ? 'usage' : 'adjustment'; // adjustment, rounding_error
}

export default defineProvider({
  id: 'google',
  name: 'Google Cloud',
  category: 'cloud',
  billing: 'postpaid',
  hosts: ['oauth2.googleapis.com', 'bigquery.googleapis.com'],
  credential: {
    type: 'Service account key',
    fields: [{ name: 'key', label: 'Service account key (JSON)', env: 'GOOGLE_BILLING_KEY', multiline: true, placeholder: '{ "type": "service_account", … }', help: 'The whole file Google gave you, from { to }.' }],
    create: 'https://console.cloud.google.com/iam-admin/serviceaccounts',
    revoke: 'https://console.cloud.google.com/iam-admin/serviceaccounts',
    steps: [
      'In Billing → Billing export, turn on "Standard usage cost" and send it to a BigQuery dataset in the US or EU multi-region.',
      'Create a service account in the project that holds the dataset, and give it the role BigQuery Job User there.',
      'When the export table appears in BigQuery, share that one table with the service account as BigQuery Data Viewer.',
      'On the service account, open Keys → Add key → Create new key → JSON, and paste the file here.',
    ],
    needs: [
      { permission: 'BigQuery Job User (roles/bigquery.jobUser) on the project', why: 'To run the query that adds up your costs.' },
      { permission: 'BigQuery Data Viewer (roles/bigquery.dataViewer) on the export table', why: 'To read that table, and nothing else.' },
    ],
    reads: ['Daily costs, taxes and credits per project and service', 'Project names'],
    power: 'limited',
    warning: 'Anyone who has this key can read your billing export and run BigQuery queries that your project pays for.',
    looksLike: (text) => readKey(text) !== null,
    problem: ({ key }) => (readKey(key) ? null : 'This is not the key file of a service account. A Gemini API key cannot read costs. Paste the whole JSON file, from { to }.'),
  },
  options: [
    { name: 'table', label: 'Billing export table', env: 'GOOGLE_BILLING_TABLE', required: true, placeholder: EXAMPLE, help: 'project.dataset.table, as BigQuery shows it. The standard and the detailed export both work.' },
    { name: 'maxGb', label: 'Most a sync may read, in GB', env: 'GOOGLE_BILLING_MAX_GB', placeholder: String(LIMIT_GB), help: 'BigQuery refuses a larger query and charges nothing for it.' },
  ],
  can: { spend: 'reported', splitBy: ['project', 'service', 'model'], counts: ['units the provider names'], balance: false, quota: false, historyDays: FIRST_DAYS, identity: true },
  limits: [
    'The export only holds costs from the day you turn it on. With a US or EU dataset, Google adds the current and the previous month.',
    'Costs usually arrive within a day, sometimes later, and Google does not promise when.',
    'Days after the newest line in the export are unknown, not zero. Days when the export was turned off look free, because Google does not add them later.',
    'Days run from midnight to midnight Pacific time, as on Google’s own reports.',
    'Gemini API costs are split by project and model, not by API key. The prepaid Gemini balance is not in the export.',
    'Totals are by day of use. An invoice can differ, because late usage and corrections go on a later one.',
    'Tax and adjustments arrive when Google issues the invoice, after the month ends. This month has none yet, and Google’s own daily reports leave them out.',
  ],
  // The Pacific day ends 7 or 8 hours after the UTC day, so both waits include 8 hours for that.
  // Corrections to a month arrive with the next month's invoice, so two months are read again. Google
  // names no limit for them, so one to older use than CostWire reads again is missed. The guide says so.
  timing: { settleHours: 56, lagHours: 32, firstDays: FIRST_DAYS, refreshDays: 65, minMinutes: 360 },
  charges: 'BigQuery charges for the data a query reads: the first 1 TiB each month is free, then about $6.25 per TiB. A sync of a small account reads well under 1 GB. One that would read more than 10 GB (about 6 cents) is refused, and you can change that limit.',
  checkedOn: '2026-12-22',
  docs: [
    'https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery-setup',
    'https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery-tables/standard-usage',
    'https://docs.cloud.google.com/billing/docs/how-to/bq-examples',
    'https://docs.cloud.google.com/billing/docs/how-to/reports',
    'https://docs.cloud.google.com/bigquery/docs/reference/rest/v2/jobs/query',
    'https://docs.cloud.google.com/bigquery/docs/reference/rest/v2/jobs/getQueryResults',
    'https://docs.cloud.google.com/bigquery/docs/reference/rest/v2/tables/get',
    'https://developers.google.com/identity/protocols/oauth2/service-account',
    'https://cloud.google.com/bigquery/pricing',
    'https://aistudio.google.com/docs/billing',
  ],

  explain(err) {
    const error = err.body?.error;
    const reason = reasonOf(err.body);
    if (error === 'invalid_grant' && /iat/.test(err.detail)) return 'Google refused the sign-in because the clock on this computer is wrong.';
    if (error === 'invalid_grant' || error === 'disabled_client') return 'Google no longer accepts this key. It was deleted or disabled, or its service account is gone.';
    if (reason === 'bytesBilledLimitExceeded') return 'The export is larger than a sync may read. Nothing was charged. Raise the limit in this account’s settings.';
    if (reason === 'notFound') return 'There is no such table. Check its name, and that the export has written its first rows.';
    if (reason === 'accessDenied') {
      return /bigquery\.jobs\.create/.test(err.detail)
        ? 'The service account may not run queries. Give it the role BigQuery Job User on the project.'
        : 'The service account may not read the export table. Give it the role BigQuery Data Viewer on that table.';
    }
    return null;
  },

  // Three requests, all free. A dry run proves both permissions and says how much the first sync,
  // the largest one, would read.
  async check(ctx) {
    const at = readOptions(ctx.options);
    const headers = await signIn(ctx);
    const table = await readTable(ctx, headers, at);
    const range = { from: addDays(ctx.range.to, 1 - FIRST_DAYS), to: ctx.range.to };
    const { totalBytesProcessed: bytes } = await ask({ ...ctx, range }, headers, at, table, { dryRun: true });
    const warnings = [];
    if (bytes === '0') warnings.push('The export has no rows yet. After you turn it on, the first ones take a few hours.');
    if (Number(bytes) > at.maxBytes) warnings.push(`The first sync would read ${(Number(bytes) / 1e9).toFixed(1)} GB, which is over your limit of ${at.maxBytes / 1e9} GB.`);
    return { identity: { id: at.account }, warnings };
  },

  async sync(ctx) {
    const { http, now } = ctx;
    const at = readOptions(ctx.options);
    const headers = await signIn(ctx);
    const table = await readTable(ctx, headers, at);
    const stopAt = Date.now() + LONG_ENOUGH;

    // A dataset can be set to delete old parts of its tables. Stay clear of the days being deleted,
    // or half a day would replace a whole one.
    const lifetime = Number(table.timePartitioning?.expirationMs);
    const kept = lifetime ? addDays(dayOf(new Date(now - lifetime)), 2) : null;

    let bytes = at.maxBytes; // that this sync may still read

    /** One query and the first page of its result, once it is there. */
    const run = async (range) => {
      for (let tries = 1; ; tries++) {
        let page = await ask({ http, range }, headers, at, table, { maximumBytesBilled: String(Math.max(bytes, 1)), maxResults: PAGE, timeoutMs: WAIT_MS });
        const { jobId, location } = page.jobReference ?? {};
        const next = (pageToken) => http.json(`${BIGQUERY}/${at.project}/queries/${jobId}`, {
          headers, query: { location, pageToken, maxResults: PAGE, timeoutMs: WAIT_MS }, again, retry: (err) => !hasFailed(err), label: LABEL,
        });
        try {
          for (let i = 0; !page.jobComplete; i++) {
            if (i === MAX_WAITS) throw new ProviderError(`${LABEL}: the query did not finish in two minutes`, { kind: 'timeout' });
            page = await next();
          }
          bytes -= Number(page.totalBytesProcessed) || 0;
          return { first: page, next };
        } catch (err) {
          if (!hasFailed(err) || tries === MAX_TRIES) throw err;
        }
      }
    };

    /** The lines of some days, the newest first. `cut` is the day in which they end, if that is too early. */
    const read = async ({ from, to }, later) => {
      const since = maxDay(from, kept);
      if (since > to) return { since, rows: [], cut: null };
      const { first, next } = await run({ from: since, to });
      const rows = [...(first.rows ?? [])];
      const stop = (why) => {
        const cut = rows.at(-1).f[0].v;
        later({ from, to: cut }, why);
        return { since, rows, cut };
      };
      let page = first;
      for (let i = 1; page.pageToken; i++) {
        if (i === MAX_PAGES || Date.now() > stopAt) return stop(LATER);
        try {
          page = await next(page.pageToken);
        } catch (err) {
          if (!isTrouble(err)) throw err;
          return stop(nextTime(err));
        }
        rows.push(...(page.rows ?? []));
      }
      return { since, rows, cut: null };
    };

    const { parts, gaps, unread } = await readParts(ctx, {
      split: (from, to) => [{ from, to }],
      cut: null,
      refused: 'BigQuery would have to read more for them than a sync may. You can raise the limit in this account’s settings.',
      read,
    });

    const names = new Map();
    const found = parts.toReversed().flatMap(({ answer }) => answer.rows);
    // Two SKUs can have one description and two prices, also on different days. Days of another sync are not seen here.
    const skus = new Map();
    for (const { f } of found) {
      const [, , , service, sku, , , , , , id] = f.map((cell) => cell.v);
      if (id) skus.set(`${service}, ${sku}`, (skus.get(`${service}, ${sku}`) ?? new Set()).add(id));
    }
    const entries = found.map(({ f }) => {
      const [day, project, name, service, sku, unit, line, amount, quantity, measure] = f.map((cell) => cell.v);
      if (project && !names.has(project)) names.set(project, name); // newest first, so this is the current name
      const kind = kindOf(line);
      // A service without its SKUs is many things at many prices, so what was used says nothing about them.
      const used = sku && kind === 'usage' && skus.get(`${service}, ${sku}`)?.size === 1 ? { quantity, measure: PLURAL[measure] ?? measure } : {};
      return { day, source: project ? { kind: 'project', id: project } : null, item: sku ? `${service}, ${sku}` : service, unit, amount, kind, ...used };
    });
    const result = { identity: { id: at.account }, sources: [...names].map(([id, name]) => ({ kind: 'project', id, name })), entries };

    if (!entries.length) {
      gaps.unshift({ what: 'costs', why: `The export has no rows from ${maxDay(ctx.range.from, kept)} on. A new export needs a few hours for its first rows.` });
      return { ...result, covered: [], gaps, unread };
    }

    // The export says nothing about the days after its newest row: nothing was used, or nothing has
    // arrived. Quiet days at the start are real zeros if the table was already being filled then.
    const newest = entries[0].day;
    if (newest < addDays(ctx.range.to, -3)) gaps.unshift({ what: `costs after ${newest}`, why: 'The export has no newer rows. A new export can need five days to catch up. Otherwise, check that it is still turned on.' });
    const covered = [];
    for (const { from, to, answer: { since, rows, cut } } of parts) {
      let start = Number(table.creationTime) < Date.parse(since) ? since : rows.at(-1)?.f[0].v ?? addDays(to, 1);
      if (cut) {
        start = addDays(cut, 1); // more lines of that day may be on the next page
        covered.push({ from: cut, to: cut, state: 'partial', reason: 'truncated' });
      } else if (start > from) {
        gaps.push({ what: `costs before ${start}`, why: 'The export has no rows for the days before.' });
      }
      const end = minDay(to, newest);
      if (start <= end) covered.push({ from: start, to: end });
    }
    return { ...result, covered, gaps, unread };
  },
});
