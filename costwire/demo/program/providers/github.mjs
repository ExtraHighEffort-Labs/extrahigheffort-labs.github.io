// GitHub: the billing usage report of one person or one organization, read a month at a time.

import { defineProvider, isPriced } from './contract.mjs';
import { addMonths, isDay, maxDay } from '../engine/days.mjs';
import { AmountError, parseAmount } from '../engine/money.mjs';
import { ProviderError } from '../sync/http.mjs';
import { byPeriod, isTooMuch, readParts, singleDays } from '../sync/parts.mjs';

const API = 'https://api.github.com';
const TOKENS = 'https://github.com/settings/personal-access-tokens';
const MONTHS_KEPT = 24;

const get = (ctx, path, label, query) => ctx.http.json(`${API}${path}`, {
  headers: {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${ctx.credentials.token}`,
    'x-github-api-version': '2026-03-10',
  },
  query,
  label,
});

/** Whose bill it is, and where its report lives. The id stays the same when the name changes. */
async function readAccount(ctx) {
  const { org } = ctx.options;
  const label = org ? 'GitHub organization' : 'GitHub account';
  const json = await get(ctx, org ? `/orgs/${encodeURIComponent(org)}` : '/user', label);
  if (!json?.id || !json.login) throw new ProviderError(`${label}: the answer is not in the documented form`, { kind: 'bad_response' });
  return {
    login: json.login,
    identity: { id: String(json.id), label: json.login },
    report: `/${org ? 'organizations' : 'users'}/${encodeURIComponent(json.login)}/settings/billing/usage`,
  };
}

/** What was used in a month, or on a single day. */
async function readUsage(ctx, report, { from, to }) {
  const [year, month, day] = from.split('-').map(Number);
  const json = await get(ctx, report, 'GitHub usage', { year, month, ...(from === to ? { day } : {}) });
  const items = json?.usageItems ?? (json && !Object.keys(json).length ? [] : null); // the list may be left out
  if (!Array.isArray(items)) throw new ProviderError('GitHub usage: the answer has no list of usage', { kind: 'bad_response' });
  return items;
}

/** GitHub names a repository with or without its owner. Both have to be the same source. */
function repository(name, owner) {
  const prefix = `${owner}/`.toLowerCase();
  return name.toLowerCase().startsWith(prefix) ? name.slice(prefix.length) : name;
}

/** 'Actions Linux' says it all. A name that leaves the product out gets it in front. */
function itemOf(row) {
  const product = String(row.product ?? '');
  const sku = String(row.sku ?? '');
  return sku.toLowerCase().startsWith(product.toLowerCase()) ? sku : [product, sku].filter(Boolean).join(', ');
}

// Seats and licenses, by their identifier or the name of it. They cost something once a month, and
// GitHub does not say on which days it lists them. AI credits and premium requests are usage.
const LICENSE = /^(copilot_(access_pay_as_you_go|(for_)?business.*|enterprise|standalone)|(github_)?(advanced_security|code_security|secret_protection)|.*_licenses?)$/;
const isLicense = ({ sku }) => LICENSE.test(String(sku ?? '').toLowerCase().replace(/[^a-z]+/g, '_'));

/** A discount lowers the bill. One that cannot be read is passed on as it is, so it gets listed. */
function negative(value) {
  try {
    return -parseAmount(value);
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return value;
  }
}

function explain(err) {
  if (/rate limit/i.test(err?.detail ?? '')) return 'GitHub is getting too many requests from this account right now. Try again in an hour.';
  if (err?.status === 401) return 'GitHub does not accept this token. It may have expired or been deleted.';
  if (err?.status === 404 && err.message.startsWith('GitHub organization')) return 'GitHub has no organization with this name. Use the name from its address: github.com/name.';
  if (err?.status === 403 || err?.status === 404) {
    return 'GitHub does not show the bill to this token. Your own account needs the account permission Plan. An organization needs the organization permission Administration (read-only), and you have to be an owner of it. If all of that is right, see the GitHub guide about classic tokens.';
  }
  return null;
}

export default defineProvider({
  id: 'github',
  name: 'GitHub',
  category: 'developer',
  billing: 'postpaid',
  hosts: ['api.github.com'],
  credential: {
    type: 'Fine-grained personal access token',
    // Not GITHUB_TOKEN: that one is often set for other tools and can usually do much more.
    fields: [{ name: 'token', label: 'Personal access token', env: 'GITHUB_BILLING_TOKEN', placeholder: 'github_pat_…' }],
    create: `${TOKENS}/new`,
    revoke: TOKENS,
    steps: [
      'Under Resource owner, choose yourself, or the organization whose bill you want to see.',
      'Leave Repository access as it is. CostWire needs no repositories.',
      'Under Permissions, add one and leave it on read-only. For yourself: Plan, an account permission. For an organization: Administration, an organization permission.',
      'Generate the token and paste it here. For an organization, also fill in its name.',
    ],
    needs: [
      { permission: 'Account permission: Plan (read-only)', why: 'For your own bill: the usage report.' },
      { permission: 'Organization permission: Administration (read-only)', why: 'For the bill of an organization. GitHub has no smaller permission for it.' },
    ],
    reads: ['Daily cost and discounts per product and repository', 'The name and id of your account or organization'],
    power: 'read-only',
    warning: 'Anyone who has this token can see your GitHub bill and the names of your repositories, and for an organization also its settings, such as installed apps and security rules. They cannot change or buy anything.',
    looksLike: (text) => /^(github_pat|ghp)_[A-Za-z0-9_]{30,}$/.test(text),
    problem: ({ token }) => (/^gh[orsu]_/.test(token) ? 'This token was made for an app or a workflow. Create a personal access token for CostWire instead.' : null),
  },
  options: [{ name: 'org', label: 'Organization', env: 'GITHUB_BILLING_ORG', placeholder: 'harbor-tools', help: 'Leave this empty to read your personal account.' }],
  can: { spend: 'reported', splitBy: ['repository', 'product'], counts: ['units the provider names'], balance: false, quota: false, historyDays: 730, identity: true },
  limits: [
    'GitHub reports everything it meters, such as Actions, Packages, Codespaces, Copilot, Models, Git LFS and metered licenses. Fixed plan prices such as GitHub Pro or Copilot Pro, Marketplace apps and taxes are not on its list of metered products.',
    'GitHub does not say how much of your included Actions usage is left. What it covered is shown as a discount, together with free runs in public repositories.',
    'Copilot that an employer or organization pays for is on their bill, not in your personal report.',
    'Repositories are listed by name. After a rename the repository shows up as a new one.',
    'An enterprise is read one organization at a time.',
  ],
  // GitHub says how late usage arrives only for a few products, with 12 hours as the longest. A day is
  // left to settle for a whole one.
  timing: { settleHours: 24, firstDays: 400, refreshDays: 35 },
  checkedOn: '2026-12-23',
  docs: [
    'https://docs.github.com/en/rest/billing/usage',
    'https://docs.github.com/en/billing/reference/billing-reports',
    'https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens',
    'https://docs.github.com/en/billing/tutorials/automate-usage-reporting',
    'https://docs.github.com/en/billing/reference/product-usage-included',
    'https://docs.github.com/en/billing/reference/product-and-sku-names',
    'https://docs.github.com/en/billing/concepts/product-billing/github-actions',
    'https://docs.github.com/en/rest/users/users',
    'https://docs.github.com/en/rest/orgs/orgs',
    'https://github.blog/changelog/2026-12-02-billing-usage-report-api-limited-to-the-past-24-months/',
  ],
  explain,

  async check(ctx) {
    const account = await readAccount(ctx);
    const [year, month, day] = ctx.range.to.split('-').map(Number);
    await get(ctx, account.report, 'GitHub usage', { year, month, day }); // anyone may read the name, not the bill
    const warnings = ctx.credentials.token.startsWith('ghp_')
      ? ['This is a classic token. It can reach far more than your bill. A fine-grained token with one read-only permission is safer.']
      : [];
    return { identity: account.identity, warnings };
  },

  async sync(ctx) {
    const { to } = ctx.range;
    const from = maxDay(ctx.range.from, addMonths(to, -MONTHS_KEPT));
    const gaps = from > ctx.range.from ? [{ what: `days before ${from}`, why: `GitHub returns the last ${MONTHS_KEPT} months only.` }] : [];

    const account = await readAccount(ctx);
    // A month that is too much for GitHub or for one answer is read one day at a time.
    const { parts, gaps: missing, unread } = await readParts({ range: { from, to }, older: ctx.older }, {
      split: byPeriod(), cut: singleDays, tooMuch: isTooMuch, read: (part) => readUsage(ctx, account.report, part),
    });
    gaps.push(...missing);

    const sources = [];
    const entries = [];
    const unclear = new Set(); // lines with a charge whose quantity does not fit its amount
    for (const part of parts) {
      for (const row of part.answer) {
        const day = String(row.date ?? '').slice(0, 10); // some dates come with a time, always in UTC
        if (isDay(day) && (day < part.from || day > part.to)) continue; // the answer is a whole month
        let source = null; // licenses and seats belong to no repository
        if (row.repositoryName) {
          const id = repository(row.repositoryName, account.login);
          source = { kind: 'repository', id };
          sources.push({ ...source, name: id });
        }
        const line = { day, source, item: itemOf(row), unit: 'USD' };
        // A forecast expects a fee again a month later and a discount every day, so a license has
        // both in one amount: what it costs.
        const [cost, discount] = isLicense(row) ? ['fee', 'fee'] : ['usage', 'discount'];
        // The quantity can be a rounded number while the amount is not, and without its SKU a line can
        // have several prices.
        const isClear = row.sku && isPriced({ quantity: row.quantity, price: row.pricePerUnit, amount: row.grossAmount });
        if (cost === 'usage' && !isClear) unclear.add([day, source?.id, line.item].join('\n'));
        const used = cost === 'usage' && isClear ? { quantity: row.quantity, measure: row.unitType } : {};
        entries.push({ ...line, ...used, kind: cost, amount: row.grossAmount }, { ...line, kind: discount, amount: negative(row.discountAmount) });
      }
    }
    for (const e of entries) if (e.quantity !== undefined && unclear.has([e.day, e.source?.id, e.item].join('\n'))) delete e.quantity;
    return { identity: account.identity, sources, entries, covered: parts.map((p) => ({ from: p.from, to: p.to })), unread, gaps };
  },
});
