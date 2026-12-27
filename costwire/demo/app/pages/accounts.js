// All accounts, each by the way it is billed: what is left of a balance or an allowance, or what
// the next bill will say. And the credits that are taken off, which no bill mentions.
import { Spark } from '../charts/bars.js';
import { patch, post, refresh, remove } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { add, alsoCameTo, cameTo, inDays, isAny, isUnknown, isZero, longDay, mainUnit, money, nearDay, plain, rough, share } from '../lib/format.js';
import { useAction, useData } from '../lib/hooks.js';
import { cx, html, useState } from '../lib/html.js';
import { ask, href, useRoute } from '../lib/router.js';
import { AccountState, Left, ReadAt } from '../ui/account.js';
import { Amount, Cadence, Day, Field, FormDialog, Select, Text, useForm } from '../ui/form.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { Confirm, say } from '../ui/overlay.js';
import { Empty, Meter, Notice, Pending, Problem, rowTo, Tabs, Versions } from '../ui/parts.js';
import { Head, Notices } from '../ui/shell.js';
import { Gaps, Unconverted } from '../ui/spend.js';

const AccountTabs = ({ now, accounts, credits }) => html`<${Tabs} label="Accounts" now=${now} tabs=${[['accounts', 'Accounts', href('/accounts'), accounts], ['credits', 'Credits', href('/accounts', { view: 'credits' }), credits]]} />`;

export function Accounts() {
  const { query } = useRoute();
  const { can } = useApp();
  const accounts = useData('/accounts', { archived: 1 });
  const credits = useData('/credits');
  const showCredits = query.view === 'credits';
  const live = accounts.data?.filter((a) => ['active', 'paused', 'file'].includes(a.status));
  return html`<${Head} title="Accounts" tabs=${html`<${AccountTabs} now=${showCredits ? 'credits' : 'accounts'} accounts=${live?.length} credits=${credits.data?.filter((c) => c.state !== 'ended').length || null} />`}>
      ${can && (showCredits ? credits.data?.length > 0 && html`<a class="button main" href=${href('/accounts', { ...query, add: 1 })}><${Icon} name="plus" size=${14} />Add</a>` : accounts.data?.length > 0 && html`<a class="button edge wide-only" href=${href('/accounts/import')}>Read a file</a><a class="button main" href=${href('/accounts/connect')}><${Icon} name="plus" size=${14} />Connect</a>`)}
    </${Head}>
    <div class="page"><${Notices} kind="loose_keys" />${showCredits ? html`<${Pending} of=${credits}>${() => html`<${Credits} list=${credits.data} accounts=${accounts.data} />`}</${Pending}>`
      : html`<${Pending} of=${accounts}>${() => html`<${List} live=${live} gone=${accounts.data.filter((a) => !live.includes(a))} />`}</${Pending}>`}</div>`;
}

const GROUPS = [
  ['prepaid', 'Paid in advance', (a) => Math.min(...a.balances.map((b) => b.runway.days ?? 9e9), 9e9)],
  ['quota', 'With an allowance', (a) => -Math.max(...a.quotas.map((q) => q.part), 0)],
  ['postpaid', 'Billed after use', (a) => -plain(mainUnit(a.month)?.total.net)],
  ['file', 'From files', (a) => -plain(mainUnit(a.month)?.total.net)],
];
const groupOf = (a) => (a.status === 'file' ? 'file' : a.about?.billing ?? 'postpaid');

/** Whose it is, in the words of its provider: only of use to tell several accounts there apart. */
const whose = (a, list) => {
  const label = a.identity.label;
  return label && !a.name.toLowerCase().includes(label.toLowerCase()) && list.some((x) => x.uid !== a.uid && x.provider === a.provider) ? label : null;
};

/** What has no exchange rate, of all of them together. */
const looseOf = (list) => [...Map.groupBy(list.flatMap((a) => a.unconverted), (r) => r.unit)].map(([unit, rows]) => ({ unit, net: rows.reduce((sum, r) => add(sum, r.net), '0') }));

function List({ live, gone }) {
  const { state } = useApp();
  const [search, setSearch] = useState('');
  const matching = live.filter((a) => `${a.name} ${a.providerName}`.toLowerCase().includes(search.trim().toLowerCase()));
  if (!live.length && !gone.length) return html`<${First} />`;
  return html`${live.length > 0 && html`<div class="directory-tools"><div><strong>${matching.length} of ${live.length} accounts</strong><span class="soft"> · ${live.filter((a) => a.state === 'error').length} connection failures</span></div>
      <label><${Icon} name="search" size=${14}/><input type="search" class="input" aria-label="Find an account" placeholder="Search accounts" value=${search} onInput=${(e) => setSearch(e.target.value)}/></label></div>
      ${!matching.length && html`<p class="soft" role="status">No matching accounts.</p>`}
      <div class="table-box"><table class="table roomy accounts"><thead><tr><th scope="col" class="name">Account</th><th scope="col" class="hide-3">What is left</th><th scope="col" class="hide-0">Pays for</th>
      <th scope="col" class="hide-1"><span class="hear">Per day</span></th><th scope="col" class="n">This month</th><th scope="col" class="n hide-2">Expected</th><th scope="col" class="n hide-0">Read</th></tr></thead>
    ${GROUPS.map(([id, name, rank]) => {
      const rows = matching.filter((a) => groupOf(a) === id).sort((a, b) => rank(a) - rank(b));
      return rows.length > 0 && html`<tbody key=${id}><tr class="group"><th scope="rowgroup" colspan="7">${name}</th></tr>${rows.map((a) => html`<${Row} key=${a.uid} a=${a} whose=${whose(a, live)} />`)}</tbody>`;
    })}</table></div>
    <${Gaps} coverage=${live.flatMap((a) => (a.coverage ? [{ account: a.uid, name: a.name, provider: a.provider, ...a.coverage }] : []))} />
    <${Unconverted} rows=${looseOf(live)} currency=${state.settings.view.currency} />`}
    ${gone.length > 0 && html`<details class="fold" open=${!live.length}><summary>${gone.length === 1 ? 'One account that is not read any more' : `${gone.length} accounts that are not read any more`}</summary>
      <ul class="plain-list">${gone.map((a) => html`<li key=${a.uid}><${Mark} provider=${a.provider} /><a class="cut" href=${href(`/accounts/${a.uid}`)}>${a.name}</a><span class="quiet">${a.status === 'archived' ? 'Archived' : 'Disconnected'}</span></li>`)}</ul></details>`}`;
}

function Row({ a, whose: label }) {
  const to = href(`/accounts/${a.uid}`);
  const month = mainUnit(a.month);
  const rest = a.month.filter((m) => m !== month && isAny(m));
  const left = a.balances.length > 0 || a.quotas.length > 0;
  const own = a.projects.filter((p) => p.key !== 'none');
  return html`<tr ...${rowTo(to)}>
    <td class="name"><span class="row"><${Mark} provider=${a.provider} /><span class="cut"><a href=${to}>${a.name}</a>${a.providerName !== a.name && !a.name.startsWith(a.providerName) && html` <span class="quiet">${a.providerName}</span>`}${label && html` <span class="quiet">${label}</span>`}${a.environment && a.environment !== 'production' && html` <span class="quiet">${a.environment}</span>`}</span></span>
      ${a.state !== 'ok' && html`<span class="under-name"><${AccountState} account=${a} /></span>`}
      ${a.question && html`<span class="under-name warn">${a.question.files ? `Are the files of ${a.question.name} from this account?` : `Is this the same account as ${a.question.name}?`}</span>`}
      ${left && html`<span class="under-name only-3"><${Left} account=${a} /></span>`}</td>
    <td class="hide-3 left-cell">${left ? html`<${Left} account=${a} />` : a.about?.can.revenue ? html`<span class="soft">What it takes in is under <a href=${href('/revenue')}>Revenue</a></span>` : ''}</td>
    <td class="hide-0"><span class="badges">${own.slice(0, 4).map((p) => html`<${Badge} key=${p.key} project=${p} class="small" tip />`)}${own.length > 4 && html`<span class="quiet">+${own.length - 4}</span>`}<span class="hear">${own.map((p) => p.name).join(', ')}</span></span></td>
    <td class="hide-1">${a.spark?.values.some((v) => v > 0) && html`<${Spark} grows values=${a.spark.values} width=${72} />`}</td>
    <td class=${cx('n', isUnknown(month) ? 'quiet' : 'strong')}>${month && cameTo(month)}${month && !isZero(month.total.credits) && html`<span class="sub">${money(month.total.gross, month.unit)} before credits</span>`}${rest.map((m) => html`<span key=${m.unit} class="sub">${alsoCameTo(m)}</span>`)}${a.unconverted.map((r) => html`<span key=${r.unit} class="sub">${month ? 'without ' : ''}${money(r.net, r.unit)}</span>`)}</td>
    <td class="n hide-2 soft">${month && a.status !== 'file' ? rough(month.forecast?.net, month.unit) : ''}</td>
    <td class="n hide-0 quiet"><${ReadAt} account=${a} /></td></tr>`;
}

const First = () => {
  const { can } = useApp();
  return html`<${Empty} title="No accounts yet" actions=${can && html`<a class="button main" href=${href('/accounts/connect')}>Connect an account</a><a class="button edge" href=${href('/accounts/import')}>Read a file</a>`}>
    Connect a provider with a key that may read its billing. CostWire asks it what was spent and what is left, and keeps the answers on this computer. For a service it cannot ask, read the CSV of its billing page.</${Empty}>`;
};

// ---------- Credits ----------

/** What a credit is taken off from. */
const forWhat = (c) => ({ account: null, provider: 'every account there', project: 'this project', source: 'only this' }[c.scope]);

function Credits({ list, accounts }) {
  const { query } = useRoute();
  const { can, today } = useApp();
  const open = list.find((c) => c.uid === query.credit);
  const rows = [...list].sort((a, b) => Number(a.state === 'ended') - Number(b.state === 'ended') || plain(b.amount) - plain(a.amount));
  return html`<p class="soft lede">A credit you were given that the bill does not show, such as a monthly allowance or a grant. CostWire takes it off what you spend.</p>
    ${rows.length ? html`<div class="table-box"><table class="table roomy"><thead><tr><th scope="col" class="name">Credit</th><th scope="col" class="hide-3">Used</th><th scope="col" class="n">Left</th><th scope="col" class="n">Of</th><th scope="col" class="n hide-2">Next</th></tr></thead>
      <tbody>${rows.map((c) => {
        const to = href('/accounts', { view: 'credits', credit: c.uid });
        const part = plain(c.amount) > 0 ? plain(c.used) / plain(c.amount) : 0;
        const ahead = c.expectedUse !== null && plain(c.amount) > 0 ? plain(c.expectedUse) / plain(c.amount) : null;
        const next = c.state === 'upcoming' ? `starts ${nearDay(c.startsOn, today)}` : c.state === 'ended' ? `ended ${nearDay(c.endsOn, today)}` : c.resetsOn && (!c.endsOn || c.resetsOn <= c.endsOn) ? `new ${nearDay(c.resetsOn, today)}` : c.endsOn ? `ends ${nearDay(c.endsOn, today)}` : '';
        return html`<tr key=${c.uid} class=${cx(c.state === 'ended' && 'quiet')} ...${can ? rowTo(to) : {}}>
          <td class="name"><span class="row">${c.provider ? html`<${Mark} provider=${c.provider} />` : html`<${Icon} name="credit" />`}<span class="cut">${can ? html`<a href=${to}>${c.name}</a>` : html`<strong>${c.name}</strong>`} <span class="quiet">${c.targetName}${forWhat(c) ? `, ${forWhat(c)}` : ''}</span></span></span></td>
          <td class="hide-3 budget-cell wide">${c.state !== 'upcoming' && html`<${Meter} part=${part} ahead=${ahead} label=${`${share(part, 1) || '0%'} used`} /><span class="sub num">${money(c.used, c.unit)}${ahead !== null && ahead > part ? `, ${rough(c.expectedUse, c.unit)} expected` : ''}</span>`}</td>
          <td class="n strong">${c.left === null ? '—' : money(c.left, c.unit)}</td><td class="n soft">${money(c.amount, c.unit)}<span class="sub">${c.period ? c.cadence.toLowerCase() : 'once'}</span></td>
          <td class="n hide-2 soft">${next}${c.resetsOn && c.state === 'active' && next.startsWith('new') && html`<span class="sub">${inDays(c.resetsOn, today)}</span>`}</td></tr>`;
      })}</tbody></table></div>` : html`<${Empty} title="No credits yet" actions=${can && html`<a class="button edge" href=${href('/accounts', { view: 'credits', add: 1 })}>Add a credit</a>`}>If a provider gives you a credit and its bill does not take it off, add it here. Otherwise every total would be too high.</${Empty}>`}
    ${can && (query.add || open) && accounts && html`<${CreditForm} key=${query.credit ?? 'new'} credit=${open} accounts=${accounts} preset=${query.account} onClose=${() => ask({ add: null, credit: null, account: null })} />`}`;
}

/** Everything a credit can belong to, in one list: accounts first, then all of a provider, then projects. */
function Target({ form, accounts, projects }) {
  const value = form.values.target ? `${form.values.scope}:${form.values.target}` : '';
  const providers = [...new Map(accounts.map((a) => [a.provider, a.providerName]))].filter(([id]) => accounts.filter((a) => a.provider === id).length > 1);
  const options = [['', 'Choose'], ...accounts.filter((a) => a.status !== 'archived').map((a) => [`account:${a.uid}`, a.name]), ...providers.map(([id, name]) => [`provider:${id}`, `Every ${name} account`]), ...projects.map((p) => [`project:${p.key}`, `Project ${p.name}`])];
  if (value && !options.some(([id]) => id === value)) options.push([value, form.values.targetName]);
  return html`<${Field} label="Taken off from" name="target">${(p) => html`<${Select} ...${p} value=${value} options=${options} onChange=${(v) => { const [scope, ...rest] = v.split(':'); form.setAll((now) => ({ ...now, scope: scope || 'account', target: rest.join(':') })); }} />`}</${Field}>`;
}

function CreditForm({ credit, accounts, preset, onClose }) {
  const { today } = useApp();
  const projects = useData('/projects').data?.projects.filter((p) => p.status === 'active') ?? [];
  const [deleting, setDeleting] = useState(false);
  const form = useForm(credit ? { scope: credit.scope, target: credit.target, targetName: credit.targetName, name: credit.name, amount: credit.amount, currency: credit.unit, period: credit.period ?? '', every: credit.every ?? 1, startsOn: credit.startsOn ?? '', endsOn: credit.endsOn ?? '', note: credit.note, from: '' }
    : { scope: 'account', target: preset ?? (accounts.length === 1 ? accounts[0].uid : ''), name: '', amount: '', currency: 'USD', period: 'month', every: 1, startsOn: '', endsOn: '', note: '', from: '' });
  const { values: v } = form;
  const newAmount = credit && v.amount !== credit.amount;
  const again = v.period !== '';
  const [drop, dropping] = useAction(async () => { await remove(`/credits/${credit.uid}`); await refresh(); say('The credit was deleted'); onClose(); });
  const [take, taking] = useAction(async (from) => {
    await remove(`/credits/${credit.uid}/amounts/${from}`);
    // Without the one in force, the one before it is.
    if (from === credit.amountFrom && !newAmount) form.set('amount', credit.amounts[credit.amounts.findIndex((x) => x.from === from) - 1].amount);
    await refresh();
    say('The amount was removed');
  });
  const save = ({ currency, targetName, from, ...rest }) => {
    const body = { ...rest, unit: currency, period: rest.period || null, every: Number(rest.every) || 1, startsOn: rest.startsOn || null, endsOn: rest.endsOn || null };
    return credit ? patch(`/credits/${credit.uid}`, { ...body, amount: newAmount ? body.amount : undefined, from: newAmount && again && from ? from : undefined }) : post('/credits', body);
  };
  if (deleting) return html`<${Confirm} title=${`Delete ${credit.name}?`} yes="Delete" busy=${dropping.busy} error=${dropping.error} onYes=${drop} onClose=${() => setDeleting(false)}><p>Spend it covered counts again, in the past as well. If the credit only ended, give it a last day instead.</p></${Confirm}>`;
  return html`<${FormDialog} title=${credit ? 'Edit credit' : 'New credit'} form=${form} submit=${credit ? 'Save' : 'Add credit'} done=${credit ? 'Saved' : 'The credit was added'} onClose=${onClose} save=${save}
      more=${credit && html`<button type="button" class="button plain" onClick=${() => setDeleting(true)}>Delete…</button>`}>
    ${credit?.listedByProvider && html`<${Notice} level="warning">This provider lists credits on its bill, and CostWire has taken them off already. If this is one of them, it counts twice.</${Notice}>`}
    <${Target} form=${form} accounts=${accounts} projects=${projects} />
    <div class="pair"><${Amount} form=${form} autofocus=${!credit && Boolean(v.target)} /><${Cadence} form=${form} /></div>
    ${newAmount && again && html`<${Day} form=${form} name="from" label="New amount from" optional help=${credit.amounts.length > 1 && credit.amountFrom !== '2000-01-01' ? `Leave it empty to correct the amount since ${longDay(credit.amountFrom)}.` : 'Leave it empty to correct the amount for the past as well.'} />`}
    ${credit?.amounts.length > 1 && html`<div class="field"><span class="label">Amounts</span><${Versions} list=${credit.amounts} since=${credit.amountFrom} unit=${credit.unit} today=${today} what="amount" busy=${taking.busy} onDrop=${take} /><${Problem} error=${taking.error} /></div>`}
    <div class="pair"><${Day} form=${form} name="startsOn" label="First day" optional help=${v.period === 'month' && v.startsOn && !v.startsOn.endsWith('-01') ? `It starts again on day ${Number(v.startsOn.slice(8))} of the month.` : null} /><${Day} form=${form} name="endsOn" label="Last day" optional help=${v.endsOn && v.endsOn < today ? 'This is in the past.' : null} /></div>
    <${Text} form=${form} name="name" label="Name" optional maxlength="120" />
    <${Text} form=${form} name="note" label="Note" optional maxlength="1000" />
  </${FormDialog}>`;
}
