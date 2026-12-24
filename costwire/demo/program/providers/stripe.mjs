// Stripe: what customers paid, what went back to them, what was passed on and what Stripe kept,
// added up per day.

import { defineProvider } from './contract.mjs';
import { addDays, dayOf, startOf } from '../engine/days.mjs';
import { AmountError, parseAmount } from '../engine/money.mjs';
import { optional, ProviderError } from '../sync/http.mjs';
import { byDays, readParts, whoIs } from '../sync/parts.mjs';

const API = 'https://api.stripe.com/v1';
const KEYS = 'https://dashboard.stripe.com/apikeys';
const DAY = 86_400; // in seconds, like Stripe's dates

// Amounts are whole numbers of the smallest unit: 1000 is 10.00 USD, 1000 JPY or 1.000 KWD.
// ISK and UGX have no smaller unit, but Stripe sends them with two decimals all the same.
const NO_DECIMALS = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);
const THREE_DECIMALS = new Set(['bhd', 'jod', 'kwd', 'omr', 'tnd']);

// What a transaction means, by its reporting category or else by its type.
const MEANS = {
  __proto__: null,
  charge: 'income',
  partial_capture_reversal: 'income', // takes off the part of a payment that was never collected
  platform_earning: 'income',
  revenue_share: 'income',
  unreconciled_customer_funds: 'income',
  payment_unreconciled: 'income', // the same, under the name of its type
  refund: 'refund',
  refund_failure: 'refund',
  charge_failure: 'refund',
  payment_reversal: 'refund',
  dispute: 'refund',
  dispute_reversal: 'refund',
  platform_earning_refund: 'refund',
  // A platform takes the whole payment, sends it to the seller and gets its own fee back. All three
  // are in this list, so without the second one the fee would count twice.
  transfer: 'passed_on',
  transfer_reversal: 'passed_on',
  fee: 'fee',
  stripe_fx_fee: 'fee',
  tax: 'fee', // on what Stripe charges
};
// Money that only moves: to your bank, into a reserve, or out through a card. What is in neither
// list, like a reward for paying by card, a contribution to a climate project or tax withheld from
// you, is named as not counted.
const MOVED = /^(advance|anticipation_|balance_transfer|connect_reserved|currency_conversion|fee_credit_|inbound_transfer|issuing_(?!disbursement)|obligation_|payment_network_|payout|reserve|risk_|stripe_balance_payment_|tax_fund|topup)/;

const get = (ctx, path, label, query) => ctx.http.json(`${API}${path}`, {
  headers: { authorization: `Bearer ${ctx.credentials.key}`, 'stripe-version': '2026-12-16.endive' },
  query,
  label,
});

/** Which account this is. It takes a permission of its own, and a key without it still works. */
async function readIdentity(ctx) {
  const account = await get(ctx, '/account', 'Stripe account');
  if (!account?.id) return null;
  return { id: account.id, label: account.settings?.dashboard?.display_name || account.business_profile?.name || undefined };
}

/** Up to 100 transactions, newest first. */
async function readPage(ctx, { from, to }, after) {
  const json = await get(ctx, '/balance_transactions', 'Stripe transactions', {
    'created[gte]': startOf(from) / 1000,
    'created[lt]': startOf(addDays(to, 1)) / 1000,
    limit: 100,
    starting_after: after,
  });
  if (!Array.isArray(json?.data)) throw new ProviderError('Stripe transactions: the answer has no list', { kind: 'bad_response' });
  return json;
}

/** All transactions of these days. */
async function readList(ctx, days) {
  const rows = [];
  let after;
  for (;;) {
    const json = await readPage(ctx, days, after);
    rows.push(...json.data);
    if (!json.has_more) return rows;
    after = json.data.at(-1)?.id;
    if (!after) throw new ProviderError('Stripe transactions: the list does not say where it goes on', { kind: 'bad_response' });
  }
}

/** Everything in the range and in the days left over. One page is enough for most shops. */
async function readAll(ctx) {
  const { data, has_more: more } = await readPage(ctx, ctx.range);
  if (!more && !ctx.older) return { parts: [{ ...ctx.range, answer: data }], gaps: [], unread: null };
  // A busy account is read a week at a time, and one with more than a page a day in single days.
  const busy = data[0]?.created - data.at(-1)?.created < DAY;
  return readParts(ctx, { what: 'payments', split: byDays(busy ? 1 : 7), read: (part) => readList(ctx, part) });
}

const dayOfRow = (row) => (Number.isInteger(row?.created) ? dayOf(new Date(row.created * 1000)) : undefined);

function addUp(rows) {
  const sums = new Map();
  const unreadable = [];
  const unknown = new Map();
  for (const row of rows) {
    if (row.balance_type === 'fee_credits') continue; // free credit from Stripe and the fees it paid for: neither is your money
    const day = dayOfRow(row);
    // Three letters only. A stablecoin would have six decimals, and guessing two would be far off.
    const unit = /^[a-z]{3}$/.test(row.currency ?? '') ? row.currency : undefined;
    const shift = NO_DECIMALS.has(unit) ? 0 : THREE_DECIMALS.has(unit) ? -3 : -2;
    const add = (type, value, sign) => {
      try {
        const key = `${day}\n${type}\n${unit}`;
        const sum = sums.get(key) ?? { day, source: null, type, unit, amount: 0n };
        sum.amount += sign * parseAmount(value, { shift });
        sums.set(key, sum);
      } catch (err) {
        if (!(err instanceof AmountError)) throw err;
        unreadable.push({ day, source: null, type, unit, amount: value }); // passed on, so it gets listed
      }
    };

    const type = MEANS[row.reporting_category] ?? MEANS[row.type];
    // Money that leaves the balance has a minus sign. Fees and refunds are kept as positive amounts,
    // so a refund that comes back is one below zero.
    if (type) add(type, row.amount, type === 'income' ? 1n : -1n);
    else if (!MOVED.test(row.reporting_category) && !MOVED.test(row.type)) {
      const name = row.reporting_category ?? row.type ?? 'unknown';
      unknown.set(name, (unknown.get(name) ?? 0) + 1);
    }
    // Any transaction can have a fee of its own, and `amount` is before it. When Stripe sells for you
    // (Managed Payments), the fee also has the sales tax that customers paid and Stripe hands over.
    add('fee', row.fee, 1n);
    for (const part of row.fee_details ?? []) {
      if (part?.type !== 'withheld_tax') continue;
      add('fee', part.amount, -1n);
      add('passed_on', part.amount, 1n);
    }
  }
  return { revenue: [...[...sums.values()].filter((sum) => sum.amount !== 0n), ...unreadable], unknown };
}

export default defineProvider({
  id: 'stripe',
  name: 'Stripe',
  category: 'payments',
  billing: 'postpaid',
  hosts: ['api.stripe.com'],
  credential: {
    type: 'Secret key with limited permissions',
    // Not STRIPE_API_KEY or STRIPE_SECRET_KEY: those are what apps take payments with.
    fields: [{ name: 'key', label: 'Secret key', env: 'STRIPE_READ_KEY', placeholder: 'rk_live_…' }],
    create: KEYS,
    revoke: KEYS,
    steps: [
      'Click Create secret key. When Stripe asks for permissions, choose custom permissions.',
      'Set Balance to Read and leave everything else on None.',
      'Create the key and paste it here. It starts with rk_live_.',
    ],
    needs: [
      { permission: 'Balance: Read', why: 'The list of payments, refunds, disputes and fees.' },
      { permission: 'Accounts: Read', optional: true, why: 'Which account the key belongs to, so your history carries on by itself when you change the key. It also shows your business details.' },
    ],
    reads: ['Payments, refunds, disputes, transfers to sellers and Stripe fees, added up per day', 'The id and name of your account, when the key may see them'],
    power: 'read-only',
    warning: 'Anyone who has this key can see your Stripe balance and every payment, refund, fee and payout in it. They cannot move money or change anything.',
    looksLike: (text) => /^rk_(live|test)_[A-Za-z0-9]{16,}$/.test(text),
    problem({ key }) {
      if (key.startsWith('pk_')) return 'This is a publishable key. It cannot read payments. Create a secret key with the permission Balance: Read.';
      if (key.startsWith('sk_org_')) return 'This key is for a whole Stripe organization. Create one for a single account, with the permission Balance: Read.';
      if (key.startsWith('sk_')) return 'This key can do anything in your Stripe account, such as sending money. Create one with only the permission Balance: Read. It starts with rk_.';
      return null;
    },
  },
  // Stripe takes its fees out of what you earn. They are next to your income, not in your spend as well.
  can: { spend: 'none', splitBy: [], balance: false, quota: false, revenue: true, historyDays: 400, identity: true },
  limits: [
    'Everything is for the whole Stripe account. Products and payment links are not told apart.',
    'Income is what customers paid, including any sales tax or VAT you have to hand over. Stripe only splits that off when it sells for you (Managed Payments).',
    'Amounts are in the currency Stripe settles in, which is not always the one the customer paid in.',
    'Days are UTC days. The Stripe Dashboard uses the time zone of your account.',
    'A bank debit counts when it is created. If it fails later, it is taken off on the day it fails.',
    'With Stripe Connect, what you send to your sellers is taken off as passed on, on the day it is sent.',
    'Money you spend from your Stripe balance, for example with Stripe cards, is not shown.',
    'Fees that Stripe takes from a bank account or card instead of your balance are not shown.',
    'With only the permission Balance, Stripe does not say which account the key belongs to. CostWire asks when you change it.',
  ],
  // Some accounts are charged their fees after the payment, usually within 36 hours. Stripe allows 25
  // requests a second and shares that with the shop itself, so CostWire stays well below.
  timing: { settleHours: 36, firstDays: 400, refreshDays: 7, minMinutes: 60, perSecond: 10 },
  checkedOn: '2026-12-22',
  docs: [
    'https://docs.stripe.com/api/balance_transactions/list',
    'https://docs.stripe.com/api/balance_transactions/object',
    'https://docs.stripe.com/reports/reporting-categories',
    'https://docs.stripe.com/reports/balance-transaction-types',
    'https://docs.stripe.com/currencies',
    'https://docs.stripe.com/keys',
    'https://docs.stripe.com/keys/permissions-reference',
    'https://docs.stripe.com/standalone-fees',
    'https://docs.stripe.com/stripe-fee-credits',
    'https://docs.stripe.com/rate-limits',
    'https://github.com/stripe/openapi',
  ],

  explain(err) {
    if (err?.status === 401) return 'Stripe does not accept this key. It may have been expired or deleted, or only part of it was copied.';
    if (err?.status === 403) return 'Stripe does not let this key read your payments. Give it the permission Balance: Read. If it has an access policy, that has to allow this computer.';
    return null;
  },

  async check(ctx) {
    await get(ctx, '/balance_transactions', 'Stripe transactions', { limit: 1 });
    const warnings = ctx.credentials.key.startsWith('rk_test_') ? ['This key is for a sandbox. It shows test payments, not real money.'] : [];
    return { identity: await optional(() => readIdentity(ctx)), warnings };
  },

  async sync(ctx) {
    const gaps = [];
    const identity = await whoIs(gaps, () => readIdentity(ctx));
    const { parts, gaps: missing, unread } = await readAll(ctx);
    const { revenue, unknown } = addUp(parts.flatMap((part) => part.answer));
    gaps.push(...missing, ...[...unknown].map(([name, count]) => ({ what: `${count} ${count === 1 ? 'transaction' : 'transactions'} (${name})`, why: 'It changed your balance, but it is not a payment, a refund, a transfer or a fee, so it is not counted.' })));
    return { identity, revenue, covered: parts.map(({ from, to }) => ({ from, to })), unread, gaps };
  },
});
