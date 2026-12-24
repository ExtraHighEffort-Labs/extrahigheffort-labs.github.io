// Twilio: charges per account, day and category, from its usage records.
//
// Twilio's total for a main account includes its subaccounts, so one key shows the whole bill.
// Which subaccount spent it takes a key of each subaccount, or the main account's Auth Token,
// which is why there are two ways to connect.

import { defineProvider } from './contract.mjs';
import { AmountError, parseAmount, toDecimal } from '../engine/money.mjs';
import { ProviderError, isRefusal, isTrouble, mapLimit } from '../sync/http.mjs';
import { extras, LONG_ENOUGH } from '../sync/parts.mjs';

const HOST = 'https://api.twilio.com';
const ACCOUNTS = `${HOST}/2010-04-01/Accounts`;
const KEYS_PAGE = 'https://1console.twilio.com/go?to=/account/__account__/settings/us1/api-keys/list';
const PERMISSION = '/twilio/billing/usage/read';
const PAGE_SIZE = 1000; // the most Twilio sends at once
const MAX_PAGES = 50;
const AT_ONCE = 6;
const CENT = 10_000_000n;

// Twilio has hundreds of categories, and most are part of another one ("sms" includes
// "sms-outbound"). These do not overlap. The rest of the bill becomes OTHER.
const ITEMS = {
  __proto__: null,
  sms: 'Texting · messages',
  mms: 'Texting · messages',
  'sms-messages-carrierfees': 'Texting · carrier fees',
  'mms-messages-carrierfees': 'Texting · carrier fees',
  'failed-message-processing-fee': 'Texting · failed message fees',
  'a2p-registration-fees': 'Texting · registration fees',
  calls: 'Calls · minutes',
  'calls-sip': 'Calls · minutes',
  'calls-client': 'Calls · minutes',
  'trunking-origination': 'Calls · minutes',
  'trunking-termination': 'Calls · minutes',
  recordings: 'Calls · recordings',
  recordingstorage: 'Calls · storage of recordings',
  transcriptions: 'Calls · recordings',
  phonenumbers: 'Phone numbers',
  shortcodes: 'Short codes',
  'authy-monthly-fees': 'Authy · monthly fees',
  'engagement-suite-packaged-plans': 'Engagement Suite · plan',
  premiumsupport: 'Support plan',
};
// Rent, plans and storage are charged on one day for a month. As usage they would make that week look dear.
const FEES = new Set(['a2p-registration-fees', 'recordingstorage', 'phonenumbers', 'shortcodes', 'authy-monthly-fees', 'engagement-suite-packaged-plans', 'premiumsupport']);
const TOTAL = 'totalprice';
const OTHER = 'Other Twilio charges';
const SUBACCOUNTS = 'Subaccounts, not split';

const usesToken = ({ credentials }) => Boolean(credentials.authToken);

// An API key logs in with its own SID, the Auth Token with that of the account.
const loginOf = ({ accountSid, authToken, keySid, keySecret }) => (authToken ? [accountSid, authToken] : [keySid, keySecret]);

function get({ http, credentials }, url, label, query) {
  const login = Buffer.from(loginOf(credentials).join(':')).toString('base64');
  http.hide(login);
  return http.json(url, { headers: { authorization: `Basic ${login}` }, query, label });
}

/** Every page of a list. `complete` is false when there are more than CostWire reads in one go. */
async function readPages(ctx, url, query, list, label) {
  const rows = [];
  let next = url;
  for (let page = 0; page < MAX_PAGES; page++) {
    const json = await get(ctx, next, label, page === 0 ? { ...query, PageSize: PAGE_SIZE } : undefined);
    if (!Array.isArray(json?.[list])) throw new ProviderError(`${label}: the answer is not in the documented form`, { kind: 'bad_response' });
    rows.push(...json[list]);
    if (!json.next_page_uri) return { rows, complete: true };
    next = new URL(json.next_page_uri, HOST); // carries the query of the first page
  }
  return { rows, complete: false };
}

// A record without a price is one CostWire cannot read, unless it says that nothing was used.
const isUnused = (r) => r.price == null && r.usage != null && Number(r.usage) === 0;

async function readUsage(ctx, sid, report, query) {
  const { rows, complete } = await readPages(ctx, `${ACCOUNTS}/${sid}/Usage/${report}.json`, query, 'usage_records', 'Twilio usage');
  return { rows: rows.map((r) => (isUnused(r) ? { ...r, price: '0' } : r)), complete };
}

const RECORDED = ['recorded-minutes', 'minutes']; // what Twilio answers, and what its documentation says

/**
 * How many minutes were recorded. Every recorded minute has the same price. Messages and calls do
 * not: texts are charged by segment and counted by message, and kinds of calls differ in price.
 */
const usedOf = (category, r) => (category === 'recordings' && RECORDED.includes(r.usage_unit) && exact(r.price) > 0n ? { quantity: r.usage, measure: 'minutes' } : {});

/** The accounts these credentials open. An API key opens one. */
async function listAccounts(ctx, gaps) {
  const { accountSid } = ctx.credentials;
  const listed = usesToken(ctx)
    ? await extras(gaps, () => 'Twilio refused to list them.')('subaccounts', () => readPages(ctx, `${ACCOUNTS}.json`, {}, 'accounts', 'Twilio accounts'))
    : null;
  // Twilio sends the Auth Token of every account along. Only these three fields are kept.
  const accounts = (listed?.rows ?? []).map((a) => ({ id: a.sid, name: a.friendly_name, owner: a.owner_account_sid }));
  return accounts.some((a) => a.id === accountSid) ? accounts : [{ id: accountSid }, ...accounts];
}

/** An exact amount, or null when it cannot be read. */
function exact(value) {
  if (typeof value === 'bigint') return value;
  try {
    return parseAmount(value);
  } catch (err) {
    if (err instanceof AmountError) return null;
    throw err;
  }
}

/**
 * What is left of Twilio's daily totals after `lines`, so that every day adds up to its total.
 * Totals are asked for before the lines, so today's lines can already hold a charge that today's
 * total does not. That is not a correction, and nothing is taken off for it.
 */
function restOf(totals, lines, line, today) {
  const known = new Map();
  for (const { day, amount } of lines) known.set(day, (known.get(day) ?? 0n) + (exact(amount) ?? 0n));
  const stated = new Map(totals.map((r) => [r.start_date, r]));
  return [...new Set([...stated.keys(), ...known.keys()])].flatMap((day) => {
    const record = stated.get(day);
    const unit = record?.price_unit;
    const total = exact(record?.price);
    const part = known.get(day) ?? 0n;
    if (day === today && (!record || (total !== null && total < part))) return [];
    if (total === null) return [{ ...line, day, amount: record?.price, unit }]; // unreadable, so it is listed as such
    if (total === part) return [];
    return [{
      ...line, day, amount: total - part, unit, kind: total < part ? 'adjustment' : 'usage', class: 'allocated',
      basis: { rule: 'remainder', total: toDecimal(total), part: toDecimal(part) },
    }];
  });
}

/** Whether an account or category has to be read by day. A charge and its refund can add up to nothing. */
const isActive = (r) => exact(r.price) !== 0n || Number(r.usage ?? 0) !== 0;

function accountProblem({ accountSid }) {
  if (/^SK/.test(accountSid)) return 'This is the SID of an API key. The Account SID starts with AC.';
  return /^AC[0-9a-fA-F]{32}$/.test(accountSid) ? null : 'An Account SID is AC followed by 32 letters and digits.';
}

function keyProblem({ accountSid, keySid }) {
  const wrong = accountProblem({ accountSid });
  if (wrong) return wrong;
  if (/^AC/.test(keySid)) return 'This is an Account SID. The SID of an API key starts with SK.';
  return /^SK[0-9a-fA-F]{32}$/.test(keySid) ? null : 'The SID of an API key is SK followed by 32 letters and digits.';
}

const ACCOUNT_SID = { name: 'accountSid', label: 'Account SID', env: 'TWILIO_ACCOUNT_SID', secret: false, placeholder: 'AC…' };

// Two places, because Twilio's own pages do not agree on where it is.
const OPEN_KEYS = 'Open the API keys page with the link here. In the Twilio Console it is under Builder tools, API Key & creds, or under Settings, Account settings.';

function explain(err) {
  if (err?.body?.code === 70051) return `Twilio does not let this key read usage. Turn on the permission ${PERMISSION}, and check that the key was made in the same account as the Account SID.`;
  if (err?.body?.code === 20003 || err?.kind === 'auth') {
    return 'Twilio does not accept this key for this account. An API key has to be made in the same account as the Account SID, in the United States region. An Auth Token has to be the primary one of that region, and must not be turned off for the account or its parent. Neither works when it was deleted or replaced, or when the account is suspended.';
  }
  return null;
}

export default defineProvider({
  id: 'twilio',
  name: 'Twilio',
  category: 'messaging',
  billing: 'postpaid',
  verified: 'live',
  hosts: ['api.twilio.com'],
  credential: {
    type: 'Restricted API key',
    fields: [
      ACCOUNT_SID,
      { name: 'keySid', label: 'API key SID', env: 'TWILIO_API_KEY', secret: false, placeholder: 'SK…' },
      { name: 'keySecret', label: 'API key secret', env: 'TWILIO_API_SECRET', help: 'Twilio shows it once, when you create the key.' },
    ],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      OPEN_KEYS,
      'Choose the United States region and click Create API key.',
      `Choose Restricted. Under Permissions, turn on ${PERMISSION} and nothing else.`,
      'Copy the SID and the secret. Twilio shows the secret only once.',
      'Paste both here, with the Account SID of the same account.',
    ],
    needs: [{ permission: PERMISSION, why: 'Daily charges per category. It opens usage records and nothing else.' }],
    reads: ['Daily charges per category', 'The total with all subaccounts together'],
    power: 'read-only',
    warning: 'Anyone who has this key can see what Twilio charges you, and nothing else.',
    looksLike: (text) => /^(AC|SK)[0-9a-fA-F]{32}$/.test(text),
    problem: keyProblem,
    alternative: {
      type: 'Auth Token',
      fields: [ACCOUNT_SID, { name: 'authToken', label: 'Auth Token', env: 'TWILIO_AUTH_TOKEN', help: 'The primary Auth Token of your main account.' }],
      steps: [
        OPEN_KEYS,
        'Choose the United States region and copy the primary Auth Token.',
        'Paste it here, with the Account SID of your main account.',
      ],
      needs: [{ permission: 'Full control of the account', why: 'It opens the usage of every subaccount with one login, and the balance. No restricted permission covers either.' }],
      reads: ['Daily charges per category, for each subaccount', 'The names of your subaccounts', 'The balance'],
      power: 'full',
      warning: 'Anyone who has the Auth Token controls your Twilio account and every subaccount. They can send messages, make calls and buy numbers, all on your bill.',
      problem: accountProblem,
    },
  },
  options: [{
    name: 'mainOnly', label: 'Leave out subaccounts', env: 'TWILIO_MAIN_ONLY', kind: 'switch',
    help: 'Turn this on when you connect every subaccount with its own key, so that nothing is counted twice.',
  }, {
    name: 'invoiced', label: 'Twilio bills this account by invoice', env: 'TWILIO_INVOICED', kind: 'switch',
    help: 'Then an empty balance does not stop anything, so it is no alarm. Only matters with the Auth Token.',
  }],
  // The balance takes the Auth Token, which is not the key to ask for, so it is not promised here.
  can: { spend: 'reported', splitBy: ['subaccount', 'category'], balance: false, quota: false, historyDays: 400, identity: true, counts: ['minutes'] },
  limits: [
    'A restricted key shows what all subaccounts cost together, but not each one. To split them, connect every subaccount with its own key, or use the Auth Token.',
    'A restricted key cannot read the balance: Twilio lists no permission for it.',
    'Usage records do not say which phone number, service or API key caused a charge.',
    'Phone numbers, short codes, storage and plans are charged on one day for a whole month. The forecast expects each of them again a month later, also one that comes only once a quarter or once a year.',
    'Twilio can show a price for what you used during a free trial, although you were never charged for it. Your first invoice shows what you really paid.',
    'Twilio\'s prices are without tax. Where it has to collect tax, it adds it in the first days of the next month. It does not say how late other charges can arrive, so the invoice has the final amounts.',
    'Twilio SendGrid has a plan and an invoice of its own. Add it as a fixed cost.',
  ],
  timing: { settleHours: 24, firstDays: 400 }, // no official figure for the delay
  checkedOn: '2026-12-22',
  docs: [
    'https://www.twilio.com/docs/usage/api/usage-record',
    'https://www.twilio.com/docs/voice/resolve-call-log-usage-discrepancies',
    'https://www.twilio.com/docs/iam/api-keys/restricted-api-keys',
    'https://www.twilio.com/docs/iam/api-keys/keys-in-console',
    'https://www.twilio.com/docs/iam/api/subaccounts',
    'https://www.twilio.com/docs/api/errors/20003',
    'https://github.com/twilio/twilio-oai',
  ],
  explain,

  async check(ctx) {
    const { accountSid } = ctx.credentials;
    await readUsage(ctx, accountSid, 'Records/Today', { Category: TOTAL });
    return {
      identity: { id: accountSid },
      warnings: [],
    };
  },

  async sync(ctx) {
    const { credentials: { accountSid }, range: { from, to } } = ctx;
    const mainOnly = ctx.options.mainOnly === 'yes';
    const gaps = [];
    let complete = true;
    const usage = async (sid, report, query) => {
      const answer = await readUsage(ctx, sid, report, { ...query, StartDate: from, EndDate: to });
      if (!answer.complete) complete = false;
      return answer.rows;
    };

    const whole = mainOnly ? [] : await usage(accountSid, 'Records/Daily', { Category: TOTAL, IncludeSubaccounts: true });
    const accounts = (await listAccounts(ctx, gaps)).filter((a) => !mainOnly || a.id === accountSid);

    // The main account has to work. A subaccount that Twilio does not show, or for which there is no
    // time left, is part of what is not split. A category that fails is part of OTHER.
    const stopAt = Date.now() + LONG_ENOUGH;
    const unread = new Map();
    const lost = new Set();
    let late = 0;
    const read = async ({ id, name }, category, ask) => {
      if (unread.has(id)) return null;
      const isMain = id === accountSid;
      if (!isMain && Date.now() > stopAt) {
        if (!category || category === TOTAL) late += unread.set(id, name ?? id) && 1;
        else lost.add(ITEMS[category]);
        return null;
      }
      try {
        return await ask();
      } catch (err) {
        if (category && category !== TOTAL && isTrouble(err)) lost.add(ITEMS[category]);
        else if (!isMain && (isRefusal(err) || isTrouble(err))) unread.set(id, name ?? id);
        else throw err;
        return null;
      }
    };

    // One request per account tells which categories were used. Only those are read by day.
    const summaries = await mapLimit(accounts, AT_ONCE, (account) => read(account, null, () => usage(account.id, 'Records', { IncludeSubaccounts: false })));
    const jobs = accounts.flatMap((account, i) => {
      const active = new Set(summaries[i]?.filter(isActive).map((r) => r.category));
      return active.size ? [TOTAL, ...Object.keys(ITEMS).filter((c) => active.has(c))].map((category) => ({ account, category })) : [];
    });
    const tables = await mapLimit(jobs, AT_ONCE, async ({ account, category }) => ({
      account, category, rows: await read(account, category, () => usage(account.id, 'Records/Daily', { Category: category, IncludeSubaccounts: false })) ?? [],
    }));

    const sources = [];
    const entries = [];
    for (const [{ id, name }, [total, ...named]] of Map.groupBy(tables, (t) => t.account)) {
      if (unread.has(id)) continue;
      const source = { kind: 'subaccount', id, name };
      const lines = named.flatMap(({ category, rows }) => rows
        .filter((r) => exact(r.price) !== 0n)
        .map((r) => ({
          day: r.start_date, source, item: ITEMS[category], amount: r.price, unit: r.price_unit,
          kind: exact(r.price) < 0n ? 'adjustment' : FEES.has(category) ? 'fee' : 'usage',
          ...usedOf(category, r),
        })));
      const all = [...lines, ...restOf(total.rows, lines, { source, item: OTHER }, to)];
      if (all.length) sources.push(source); // one that cost nothing should not turn into an empty app
      entries.push(...all);
    }

    if (!mainOnly) {
      const rest = restOf(whole, entries, { source: null, item: SUBACCOUNTS }, to);
      entries.push(...rest);
      if (rest.some((e) => typeof e.amount === 'bigint' && e.amount >= CENT)) { // less than that is rounding
        const names = [...unread.values()];
        gaps.push({
          what: 'which subaccount spent it',
          why: !usesToken(ctx)
            ? 'This key shows what your subaccounts cost together, but not each one. Connect every subaccount with its own key and turn on “Leave out subaccounts” here, or connect with the Auth Token.'
            : late ? `There was no time left to read ${late} of your ${accounts.length - 1} subaccounts, so part of the bill is not split.`
              : `Twilio did not show ${names.length ? `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' and others' : ''}` : 'every subaccount'}, so part of the bill is not split.`,
          minor: true,
        });
      }
    }
    if (lost.size) gaps.push({ what: [...lost].join(', '), why: `CostWire could not read all of them this time. What is missing there is part of “${OTHER}”.`, minor: true });
    if (!complete) gaps.push({ what: 'some usage records', why: 'Twilio sent more pages than CostWire reads in one go.' });

    // Subaccounts have no balance of their own.
    const balance = accounts.some((a) => a.id === accountSid && a.owner === accountSid)
      ? await extras(gaps, () => 'Twilio refused to show the balance.')('balance', async () => ({ json: await get(ctx, `${ACCOUNTS}/${accountSid}/Balance.json`, 'Twilio balance') }))
      : null;

    return {
      identity: { id: accountSid },
      sources,
      entries,
      covered: [complete ? { from, to } : { from, to, state: 'partial', reason: 'truncated' }],
      readings: balance ? [{ unit: balance.json?.currency, amount: balance.json?.balance, after: ctx.options.invoiced === 'yes' ? 'billed' : 'stops' }] : [],
      gaps,
    };
  },
});
