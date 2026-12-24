// One account, told the way it is billed: how long its balance lasts, how much of its allowance
// is used, or what its bill has come to. Next to that: how it is read, and with which key.
import { BalanceChart } from '../charts/balance.js';
import { BarChart } from '../charts/bars.js';
import { MonthChart } from '../charts/month.js';
import { patch, post, refresh, remove } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { partsOf } from '../lib/colors.js';
import { addMonths, ago, cameTo, count, hereDay, isMoney, isNegative, isUnknown, isZero, longDay, mainUnit, moment, money, monthEnd, monthName, monthStart, nearDay, plain, range, rough, shortDay, usedPart } from '../lib/format.js';
import { useAction, useData, useRemembered } from '../lib/hooks.js';
import { html, useState } from '../lib/html.js';
import { go, href, useRoute } from '../lib/router.js';
import { AlertsShort } from '../ui/alert.js';
import { balanceLasts, BILLING, isGone, Power, quotaLasts, quotaLevel, quotaUsed, ReadAt, useReading, whenDay } from '../ui/account.js';
import { FileList } from '../ui/files.js';
import { Amount, Check, Day, FormDialog, Pick, Text, useForm } from '../ui/form.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { More } from '../ui/more.js';
import { Confirm, Hint, Item, say } from '../ui/overlay.js';
import { Empty, Facts, Meter, Notice, Pending, Problem, Segments } from '../ui/parts.js';
import { PeriodPicker, periodOf } from '../ui/question.js';
import { Rows } from '../ui/rows.js';
import { Head, Notices } from '../ui/shell.js';
import { Big, Compared, Nothing, Others, Sureness, Total, Unconverted } from '../ui/spend.js';

const LIVE = new Set(['active', 'paused']);
/** What to say when an account let go of its key: also that the key is still there, when it is. */
const andKey = (text) => ({ kept }) => (kept ? `${text}, but its key could not be deleted yet` : text);

export function Account({ id }) {
  const { query } = useRoute();
  const { can, demo } = useApp();
  const page = useData(`/accounts/${id}`);
  // What is only known from files may end months ago: begin where they end, not with an empty month.
  const until = page.data?.status === 'file' && page.data.files?.to;
  const asked = periodOf(query);
  const question = until && !Object.keys(asked).length ? { month: until.slice(0, 7) } : asked;
  const spend = useData('/spend', { ...question, account: id, group: 'source' });
  const [open, setOpen] = useState(null);
  const close = () => setOpen(null);
  const a = page.data;
  const reading = useReading(id);
  const [read, trying] = useAction(async () => { await post('/sync', { accounts: [id] }); await refresh(); });
  const [set, setting] = useAction(async (change, words) => { await patch(`/accounts/${id}`, change); await refresh(); say(words); });
  const live = a && LIVE.has(a.status);
  return html`<${Head} title=${a?.name ?? 'Account'} back=${['Accounts', '/accounts']} lead=${a && html`<${Mark} provider=${a.provider} />`}><${PeriodPicker} period=${spend.data?.period} />
      ${can && a && html`
        ${live && !demo && html`<button type="button" class="button edge wide-only" disabled=${Boolean(reading)} onClick=${read}><${Icon} name="sync" size=${14} />Read now</button>`}
        <${More}>${(shut) => html`
          <${Item} icon="edit" close=${shut} onClick=${() => setOpen('edit')}>Edit…</${Item}>
          ${a.about && html`<${Item} icon="key" close=${shut} href=${href(`/accounts/connect/${a.provider}`, { account: id })}>${a.credential ? 'Replace the key…' : a.status === 'file' ? 'Connect it…' : 'Connect it again…'}</${Item}>`}
          <${Item} icon="file" close=${shut} href=${href('/accounts/import', { account: id })}>${a.status === 'file' ? 'Read another file…' : 'Fill gaps from a file…'}</${Item}>
          ${live && !demo && html`<${Item} icon="sync" close=${shut} onClick=${read}>Read now</${Item}>`}
          ${live && html`<${Item} icon=${a.status === 'paused' ? 'play' : 'pause'} close=${shut} onClick=${() => set({ paused: a.status !== 'paused' }, a.status === 'paused' ? `${a.name} is read again` : `${a.name} is paused`)}>${a.status === 'paused' ? 'Read it again' : 'Pause reading'}</${Item}>`}<hr />
          <${Item} icon="merge" close=${shut} onClick=${() => setOpen('join')}>Join with another account…</${Item}>
          ${live && html`<${Item} icon="unplug" close=${shut} onClick=${() => setOpen('disconnect')}>Disconnect…</${Item}>`}
          ${!live && !isEmpty(a) && html`<${Item} icon=${a.status === 'archived' ? 'restore' : 'archive'} close=${shut} onClick=${() => set({ archived: a.status !== 'archived' }, a.status === 'archived' ? `${a.name} is back` : `${a.name} is archived`)}>${a.status === 'archived' ? 'Take out of the archive' : 'Archive'}</${Item}>`}
          <${Item} icon="remove" close=${shut} danger onClick=${() => setOpen('erase')}>Erase with its history…</${Item}>`}</${More}>`}
    </${Head}>
    <div class="page"><${Problem} error=${trying.error ?? setting.error} /><${Notices} kind="loose_keys" /><${Pending} of=${page}>${() => html`<${Board} a=${a} spend=${spend} question=${question} open=${setOpen} />`}</${Pending}></div>
    ${open === 'edit' && html`<${Edit} a=${a} onClose=${close} />`}
    ${open === 'join' && html`<${Join} a=${a} onClose=${close} />`}
    ${open === 'top-up' && html`<${TopUp} a=${a} onClose=${close} />`}
    ${open === 'disconnect' && html`<${Disconnect} a=${a} onClose=${close} />`}
    ${open === 'erase' && html`<${Erase} a=${a} onClose=${close} />`}`;
}

function Board({ a, spend, question, open }) {
  const billing = a.about?.billing ?? 'postpaid';
  const first = billing === 'prepaid' && a.balances.length ? 'balance' : billing === 'quota' && a.quotas.length ? 'quota' : 'bill';
  return html`<div class="board">
    <div class="board-main">
      <${Question} a=${a} /><${Trouble} a=${a} open=${open} />
      ${first === 'balance' && a.balances.map((b, i) => html`<${Balance} key=${b.unit} a=${a} b=${b} first=${i === 0} />`)}
      ${first === 'quota' && a.quotas.map((q) => html`<${Quota} key=${q.id} q=${q} named=${a.quotas.length > 1} />`)}
      <${Spent} a=${a} spend=${spend} question=${question} main=${first === 'bill'} />
      <${Running} a=${a} />
    </div>
    <aside class="board-rail" aria-label="About this account">
      <${Attention} list=${a.alerts} />
      ${first !== 'balance' && a.balances.length > 0 && html`<${SmallBalances} a=${a} />`}
      ${first !== 'quota' && a.quotas.length > 0 && html`<${SmallQuotas} list=${a.quotas} />`}
      <${Payers} a=${a} /><${TopUps} a=${a} open=${open} /><${Credits} a=${a} /><${Reading} a=${a} /><${Files} a=${a} /><${Key} a=${a} /><${Limits} a=${a} />
    </aside>
  </div>`;
}

// ---------- What has to be said first ----------

/** Only the owner can say whether two keys open the same account. */
function Question({ a }) {
  const { can } = useApp();
  const [answer, { busy, error }] = useAction(async (value) => {
    const done = await post(`/accounts/${a.uid}/identity`, { answer: value });
    if (done.account !== a.uid) go(`/accounts/${done.account}`, { replace: true });
    await refresh();
    say(value === 'same' ? 'The two are one account now' : 'They stay apart');
  });
  if (!a.question) return null;
  const other = html`<a href=${href(`/accounts/${a.question.key}`)}>${a.question.name}</a>`;
  return html`<${Notice} level="warning" icon="help">${a.question.files
      ? html`<strong>Are the files of ${other} from this account?</strong><span>It was known from files, and now there is a key as well. If both are about one account, they become one and every day counts once. Until you answer, days that both know count twice.</span>`
      : html`<strong>Is this the same account as ${other}?</strong><span>${a.question.told ? 'Nobody wrote down whose that one is.' : `The key changed, and ${a.providerName} does not say whose it is.`} If it is the same account, both histories become one. Until you answer${a.question.twice ? ', days that both know count twice.' : ' they stay apart, so nothing is counted twice.'}</span>`}
    ${can && html`<div class="form-foot"><button type="button" class="button edge small" disabled=${busy} onClick=${() => answer('same')}>The same account</button><button type="button" class="button edge small" disabled=${busy} onClick=${() => answer('different')}>A different one</button></div>`}
    <${Problem} error=${error} /></${Notice}>`;
}

/** Known from files only, and none of them counts right now. It stays in the archive until one does. */
const isEmpty = (a) => a.status === 'archived' && !a.lastGoodAt && a.imports.length > 0 && !a.files;

function Trouble({ a, open }) {
  const { can, now, today } = useApp();
  if (a.retired) return html`<${Notice} level="warning">${a.retired}</${Notice}>`;
  const connect = can && a.about && html`<div class="form-foot"><a class="button edge small" href=${href(`/accounts/connect/${a.provider}`, { account: a.uid })}>${a.credential ? 'Use another key' : 'Connect it again'}</a></div>`;
  if (a.status === 'file' && a.files) return html`<${Notice} icon="file"><span>Known from files until ${nearDay(a.files.to, today)}. Later days count as soon as there is a file for them.</span>${can && html`<div class="form-foot"><a class="button edge small" href=${href('/accounts/import', { account: a.uid })}>Read the next one</a>${a.about && html`<a class="button edge small" href=${href(`/accounts/connect/${a.provider}`, { account: a.uid })}>Connect it instead</a>`}</div>`}</${Notice}>`;
  if (isEmpty(a)) return html`<${Notice} icon="archive">Archived. None of its files counts right now. Put one back, or read another.</${Notice}>`;
  if (a.status === 'archived' && a.files && !a.lastGoodAt) return html`<${Notice} icon="archive">Archived. What its files say still counts.</${Notice}>`;
  if (a.status === 'disconnected' || a.status === 'archived') return html`<${Notice} icon="unplug"><span>${a.status === 'archived' ? 'Archived.' : 'Disconnected.'} It is not read any more. What was read before still counts${a.lastGoodAt ? `, the last time on ${longDay(a.lastGoodAt.slice(0, 10))}` : ''}.</span>${connect}</${Notice}>`;
  if (a.status === 'paused') return html`<${Notice} icon="pause">Paused. It is only read when you ask for it.</${Notice}>`;
  if (a.state === 'never') return html`<${Notice} icon="clock">Not read yet.</${Notice}>`;
  if (a.state === 'error') {
    return html`<${Notice} level="critical"><strong>This account cannot be read${a.lastGoodAt ? ` since ${moment(a.lastGoodAt)}` : ''}</strong><span>${a.error}</span>
      ${a.retryAfter && a.retryAfter > now && html`<span class="soft">CostWire waits until ${moment(a.retryAfter)} before it asks again.</span>`}${['auth', 'permission', 'no_key'].includes(a.errorKind) && connect}${a.errorKind === 'settings' && can && html`<div class="form-foot"><button type="button" class="button edge small" onClick=${() => open('edit')}>Enter it</button></div>`}</${Notice}>`;
  }
  if (a.state === 'stale') return html`<${Notice} level="warning">Last read ${ago(a.lastGoodAt, now)}. What was spent since then is missing.</${Notice}>`;
  return null;
}

// ---------- By the way it is billed ----------

function Balance({ a, b, first }) {
  const { state, today } = useApp();
  const [tone, words] = balanceLasts(b, { soon: state.settings.alerts.runwayDays, today });
  const history = a.balanceHistory.find((h) => h.unit === b.unit)?.readings ?? [];
  const month = a.month.find((m) => m.unit === b.unit);
  const parts = Object.entries(b.parts ?? {}).filter(([, value]) => !isZero(value));
  return html`<section class="now" aria-label=${b.label}>
      <div class="now-main"><${Big} value=${b.amount} unit=${b.unit} /><p class="now-words">left${words && html`, <span class=${tone}>${words}</span>`}${b.runway.on && b.runway.days < 90 && `, until ${nearDay(b.runway.on.slice(0, 10), today)}`}</p></div>
      <${Facts} list=${[
        b.perDay !== null && !isZero(b.perDay) && ['A usual day', rough(b.perDay, b.unit)], month && ['This month', cameTo(month)],
        month && LIVE.has(a.status) && [`Expected by ${shortDay(monthEnd(today))}`, rough(month.forecast?.net, b.unit)],
        ...parts.map(([name, value]) => [{ granted: 'Of that granted', toppedUp: 'Of that topped up' }[name] ?? name, money(value, b.unit)]),
      ]} />
      ${first && html`<div class="now-foot"><span>Read <${ReadAt} account=${a} />.</span>${b.after === 'billed' && html`<span>When it is used up, the rest is billed.</span>`}${b.paceDays > 0 && b.runway.days !== undefined && html`<span>A usual day is the average of the last ${b.paceDays === 1 ? 'full day' : `${b.paceDays} full days`}.</span>`}</div>`}
    </section>
    ${history.length > 1 && html`<${BalanceChart} unit=${b.unit} readings=${history} events=${a.events} runway=${b.runway} low=${b.low} today=${today} />`}`;
}

function Quota({ q, named }) {
  const { state, today } = useApp();
  const { alerts } = state.settings;
  const [tone, words] = quotaLasts(q, { today, alerts });
  const days = q.runway.days;
  const shown = (value) => (isMoney(q.unit) ? money(value, q.unit) : Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 }));
  return html`<section class="now quota" aria-label=${q.label}>
    <div class="now-main"><p class="big">${usedPart(q.part)}</p><p class="now-words">of ${isMoney(q.unit) ? `${money(String(q.limit), q.unit, { places: 0 })} used` : `${Number(q.limit).toLocaleString('en-US')} ${q.unit} used`}${words && html`, <span class=${tone}>${words}</span>`}</p></div>
    <${Facts} list=${[
      ['Used', shown(String(q.used))], ['Left', shown(q.left)], q.perDay !== null && !isZero(q.perDay) && ['A usual day', `≈ ${shown(q.perDay)}`],
      q.resetsAt && ['Starts again', nearDay(q.resetsAt.slice(0, 10), today)],
    ]} />
    <div class="quota-bar"><${Meter} part=${q.part} level=${quotaLevel(q, alerts)} label=${`${usedPart(q.part)} used`} /></div>
    <div class="now-foot">${named && html`<span>${q.label}.</span>`}
      ${q.early && html`<span class=${tone}>At the usual pace it is used up ${whenDay(q.runway.on, today)}${q.resetsAt ? `, before it starts again` : ''}.</span>`}
      ${!q.early && days !== undefined && q.resetsAt && html`<span>At the usual pace it is enough until it starts again.</span>`}
      <span>${{ stops: 'At the limit, requests fail.', billed: 'What goes beyond it is billed.', notice: 'The limit sends a message and stops nothing.' }[q.after] ?? ''}</span></div>
  </section>`;
}

/** What was spent or used, for every way of billing: the number, the days, and what it was for. */
function Spent({ a, spend, question, main: leads }) {
  const { today } = useApp();
  const s = spend.data;
  if (!s) return html`<${Pending} of=${spend}>${() => null}</${Pending}>`;
  const main = mainUnit(s.units, a.month[0]?.unit);
  if (!main) return html`<${Silent} a=${a} s=${s} />`;
  const credited = !isZero(main.total.credits);
  const words = html`${s.period.id === 'month' ? 'this month' : range(s.period.from, s.period.through, { today })}${credited ? ', after credits' : ''}`;
  const foot = html`<div class="now-foot"><${Sureness} figures=${main.total} unit=${main.unit} question=${{ ...question, account: a.uid }} coverage=${s.coverage} /><${Others} units=${s.units} main=${main} words="Also:" /></div><${Unconverted} rows=${s.unconverted} ahead=${s.unconvertedAhead} currency=${s.main} />`;
  const ahead = s.period.current && s.period.daysLeft > 0 && LIVE.has(a.status);
  const all = { ...question, account: a.uid };
  return html`${leads && html`<section class="now" aria-label=${s.period.name}>
      <div class="now-main"><${Total} of=${main} /><p class="now-words">${words} <${Compared} compare=${main.compare} unit=${main.unit} question=${all} /></p></div>
      <${Facts} list=${[
        ahead && [`Expected by ${shortDay(s.period.to)}`, rough(main.forecast?.net, main.unit)],
        credited && ['Before credits', money(main.total.gross, main.unit)], credited && ['Credits', money(main.total.credits, main.unit)],
      ]} />${foot}</section>`}
    <${Chart} a=${a} s=${s} main=${main} question=${all} old=${spend.old} />
    <${Uses} a=${a} s=${s} unit=${main.unit} question=${all} old=${spend.old} lead=${!leads && html`<div class="uses-lead"><p class="soft"><strong class="num">${isUnknown(main) ? 'Unknown' : cameTo(main)}</strong> ${words} <${Compared} compare=${main.compare} unit=${main.unit} question=${all} /></p>${foot}</div>`} />`;
}

const Silent = ({ a, s }) => {
  const { today } = useApp();
  const { period } = s;
  if (a.about?.can.revenue) return html`<div class="empty"><h2>${a.providerName} brings money in</h2><p>What it takes for that is under <a href=${href('/revenue')}>Revenue</a>, as fees.</p></div>`;
  if (a.files && period.from > a.files.to) return html`<div class="empty"><h2>No file is about ${period.id === 'month' ? 'this month' : range(period.from, period.through, { today })} yet</h2></div>`;
  if (!LIVE.has(a.status) && !a.lastGoodAt && !a.files) return null;
  const when = period.id === 'month' ? 'this month' : `from ${range(period.from, period.through, { today })}`;
  if (isGone(a, period)) return html`<${Empty} title=${`Nothing is recorded ${when}`}>It is not read any more, so CostWire does not know whether it still costs something.</${Empty}>`;
  if (a.about?.can.spend === 'none') return html`<${Empty} title=${`No use is recorded ${when}`}>${a.providerName} does not say what it charges. Its price can be added as a <a href=${href('/costs', { add: 1 })}>fixed cost</a>.</${Empty}>`;
  return html`<${Nothing} title=${`Nothing was spent ${when}`} unread=${`Nothing is recorded ${when}`} coverage=${s.coverage} unconverted=${s.unconverted} currency=${s.main} units=${s.units} />`;
};

const VIEWS = [['so-far', 'So far'], ['per-day', 'Per day'], ['year', '12 months']];

function Chart({ a, s, main, question, old }) {
  const { today } = useApp();
  const [chosen, choose] = useRemembered('account-chart', 'per-day');
  const { from, to, current } = s.period;
  const whole = from === monthStart(from) && to === monthEnd(from);
  const kind = chosen === 'so-far' && !whole ? 'per-day' : chosen;
  const year = useData(kind === 'year' ? '/spend' : null, { account: a.uid, period: '12m', interval: 'month', group: 'project', stack: 1, unit: main.unit });
  const before = useData(kind === 'so-far' ? '/spend' : null, { account: a.uid, month: addMonths(monthStart(from), -1).slice(0, 7), group: 'class', unit: main.unit });
  const controls = html`<${Segments} label="What the chart shows" value=${kind} onChange=${choose} options=${VIEWS.filter(([id]) => id !== 'so-far' || whole)} />`;
  const pick = (p) => go(href('/spend', { account: a.uid, from: p.day, to: p.to > today ? today : p.to, group: 'item' }));
  if (kind === 'year') {
    if (!year.data) return html`<${Pending} of=${year}>${() => null}</${Pending}>`;
    return html`<${BarChart} title="The last 12 months" series=${year.data.series} interval="month" today=${today} controls=${controls} parts=${partsOf('project', year.data.series, year.data.rows)} height=${190} onPick=${pick} pickText="Click to see what it was" old=${year.old} />`;
  }
  if (kind === 'per-day') return html`<${BarChart} title=${{ day: 'Per day', week: 'Per week', month: 'Per month' }[s.interval]} series=${s.series} interval=${s.interval} today=${today} controls=${controls} height=${190} onPick=${pick} pickText="Click to see what it was" old=${old} />`;
  const then = before.data?.series;
  // An allowance that begins with the month is a line it should stay under.
  const cap = a.quotas.find((q) => q.unit === main.unit && !q.covers && q.resetsAt?.slice(8, 10) === '01' && current);
  return html`<${MonthChart} title="Month so far" series=${s.series} today=${current ? today : to} controls=${controls} height=${190} old=${old} limit=${cap ? String(cap.limit) : null} limitName="Allowance"
    before=${then?.unit === main.unit && then.points.some((p) => !isZero(p.net)) ? then : null} beforeName=${monthName(addMonths(monthStart(from), -1), { year: false })} />`;
}

const USES = [['source', 'Keys and workspaces'], ['item', 'Models and items'], ['project', 'Projects']];

function Uses({ a, s, unit, question, old, lead }) {
  const split = s.rows.length > 1 || s.rows.some((r) => r.kind !== 'none');
  const options = USES.filter(([id]) => id !== 'source' || split);
  const [wanted, setWanted] = useState(options[0][0]);
  const group = options.some(([id]) => id === wanted) ? wanted : options[0][0];
  const other = useData(group === 'source' ? null : '/spend', { ...question, group });
  const data = group === 'source' ? s : other.data;
  return html`<section class="block"><div class="block-head"><h2>What it is made of</h2><${Segments} label="Split by" value=${group} options=${options} onChange=${setWanted} /></div>${lead}
    ${!data ? html`<${Pending} of=${other}>${() => null}</${Pending}>` : data.rows.length ? html`<${Rows} key=${group} group=${group} rows=${data.rows} period=${data.period} unit=${unit} question=${question} old=${old || other.old} />` : html`<p class="quiet">Nothing is recorded.</p>`}</section>`;
}

/** Machines that cost money for as long as they exist, used or not. */
function Running({ a }) {
  const list = a.resources.filter((r) => r.state === 'running' || r.perHour);
  if (!list.length) return null;
  const month = (r) => plain(r.perHour) * 730;
  return html`<section class="block"><h2>Running now</h2><div class="table-box"><table class="table"><thead><tr><th scope="col" class="name">What</th><th scope="col" class="hide-3">State</th><th scope="col" class="n">An hour</th><th scope="col" class="n hide-3">If it runs all month</th></tr></thead>
    <tbody>${list.map((r) => html`<tr key=${r.id}><td class="name"><span class="cut"><strong>${r.name}</strong> <span class="quiet">${r.kind}</span></span></td><td class="hide-3 soft">${r.state === 'running' ? 'Running' : 'Stopped'}</td><td class="n">${r.perHour ? money(r.perHour, r.unit ?? 'USD') : '—'}</td><td class="n hide-3 soft">${r.perHour ? `≈ ${money(String(Math.round(month(r) * 100) / 100), r.unit ?? 'USD')}` : ''}</td></tr>`)}</tbody></table></div></section>`;
}

// ---------- The rail ----------

const Attention = ({ list }) => list.length > 0 && html`<section class="block"><h2>Needs a look</h2><${AlertsShort} list=${list} /></section>`;

function SmallBalances({ a }) {
  const { state, today } = useApp();
  return html`<section class="block"><h2>Balance</h2>${a.balances.map((b) => {
    const [tone, words] = balanceLasts(b, { soon: state.settings.alerts.runwayDays, today });
    return html`<p key=${b.unit}><strong class="num">${money(b.amount, b.unit)}</strong> <span class=${tone}>${words}</span></p>`;
  })}</section>`;
}

function SmallQuotas({ list }) {
  const { state, today } = useApp();
  const { alerts } = state.settings;
  return html`<section class="block"><h2>${list.length === 1 ? 'Limit' : 'Limits'}</h2><ul class="budget-list">${list.map((q) => {
    const [tone, words] = quotaLasts(q, { today, alerts });
    return html`<li key=${q.id} class="stack-tight"><span class="row"><strong class="cut">${q.label}</strong><span class="push num quiet nowrap">${usedPart(q.part)}</span></span><${Meter} part=${q.part} level=${quotaLevel(q, alerts)} label=${`${usedPart(q.part)} used`} /><small class="soft">${quotaUsed(q)}${words && html`, <span class=${tone}>${words}</span>`}${q.covers ? `. Only for ${q.covers}` : ''}</small></li>`;
  })}</ul></section>`;
}

const Payers = ({ a }) => {
  const { can } = useApp();
  const list = a.projects.filter((p) => p.key !== 'none' && !isZero(p.net));
  const loose = a.projects.find((p) => p.key === 'none' && !isZero(p.net));
  if (!list.length && !loose) return null;
  const unit = a.month[0]?.unit;
  return html`<section class="block"><h2>Pays for</h2><ul class="due-list">${list.map((p) => html`<li key=${p.key}><a href=${href(`/projects/${p.key}`)}><${Badge} project=${p} class="small" /><span class="cut">${p.name}</span><span class="num">${money(p.net, unit)}</span></a></li>`)}
      ${loose && html`<li><a href=${href('/projects/assign', { account: a.uid })}><${Badge} class="small" /><span class="cut">Unassigned</span><span class="num">${money(loose.net, unit)}</span></a></li>`}</ul>
    ${can && html`<p class="more"><a href=${href('/projects/assign', { account: a.uid })}>Change who pays</a></p>`}</section>`;
};

const EVENT = { top_up: 'Top-up', grant: 'Granted', refund: 'Paid back', expiry: 'Expired', adjustment: 'Correction' };
// Why an entry does not count, where spend is worked out from the balance.
const FATE = {
  waiting: () => 'It counts as soon as the balance shows it.',
  before: () => 'It was in the balance when CostWire first read it, so it changes nothing.',
  unread: () => 'The balance could not be read then, so it changes nothing.',
  unmatched: (e) => `No ${isNegative(e.amount) ? 'fall' : 'rise'} in the balance fits this, so it is not counted. Is the day right?`,
};

function TopUps({ a, open }) {
  const { can, today } = useApp();
  const [all, setAll] = useState(false);
  const [drop, { error }] = useAction(async (e) => { await remove(`/accounts/${a.uid}/events/${e.id}`); await refresh(); say('Removed'); });
  const [insist, { busy, error: refused }] = useAction(async (e) => { await patch(`/accounts/${a.uid}/events/${e.id}`, { sure: true }); await refresh(); say('Counted'); });
  if (!a.balances.length || !LIVE.has(a.status)) return null;
  const shown = all ? a.events : a.events.filter((e, i) => i < 3 || e.fate === 'unmatched');
  const removable = can && shown.some((e) => e.origin === 'user');
  return html`<section class="block"><h2 class="row">Money added<${Hint} label="Why this matters"><p>${a.about?.can.spend === 'estimated' ? `${a.providerName} only says how much is left. CostWire works out the spend from that, so it has to know when money was added.` : 'When money was added. The chart shows it.'}</p></${Hint}></h2>
    ${shown.length ? html`<ul class="due-list">${shown.map((e) => html`<li key=${e.id} class="ends"><span class="row"><span class="soft nowrap">${nearDay(e.at.slice(0, 10), today)}</span><span class="cut">${EVENT[e.kind]}${e.note && html` <small>${e.note}</small>`}</span><span class="num push">${money(e.amount, e.unit, { sign: true })}</span>
        ${FATE[e.fate] && html`<small class="fate">${FATE[e.fate](e)}${can && e.fate === 'unmatched' && html` <button type="button" class="text-quiet" disabled=${busy} onClick=${() => insist(e)}>Count it anyway</button>`}</small>`}</span>
      ${removable && (e.origin === 'user' ? html`<button type="button" class="icon-button small" aria-label=${`Remove the ${EVENT[e.kind].toLowerCase()} of ${shortDay(e.at.slice(0, 10))}`} data-tip="Remove" onClick=${() => drop(e)}><${Icon} name="close" size=${13} /></button>` : html`<span class="slot"></span>`)}</li>`)}</ul>` : html`<p class="soft">None on record.</p>`}
    <${Problem} error=${error ?? refused} />
    <p class="more row">${a.events.length > 3 && html`<button type="button" class="text-quiet" onClick=${() => setAll(!all)}>${all ? 'Fewer' : `All ${a.events.length}`}</button>`}${can && html`<button type="button" class="text-quiet" onClick=${() => open('top-up')}>Add one</button>`}</p></section>`;
}

function Credits({ a }) {
  const { can, today } = useApp();
  const { data } = useData('/credits');
  // What a credit pays for here can also be one of its keys, or a project it works for.
  const mine = { account: [a.uid], provider: [a.provider], source: a.sources.map((s) => String(s.id)), project: a.projects.map((p) => p.key) };
  const list = (data ?? []).filter((c) => c.state !== 'ended' && mine[c.scope]?.includes(c.target));
  if (!list.length) return can && (LIVE.has(a.status) || a.status === 'file') && a.month.some((m) => m.money) ? html`<section class="block"><h2>Credits</h2><p class="soft">None. <a href=${href('/accounts', { view: 'credits', add: 1, account: a.uid })}>Add one</a> if the bill leaves it out.</p></section>` : null;
  return html`<section class="block"><h2>Credits</h2><ul class="budget-list">${list.map((c) => html`<li key=${c.uid}><a href=${href('/accounts', { view: 'credits', credit: c.uid })}><span class="row"><strong class="cut">${c.name}</strong><span class="num push nowrap">${money(c.left, c.unit)} <span class="quiet">left</span></span></span>${['source', 'project'].includes(c.scope) && html`<small class="soft">Only for ${c.targetName}</small>`}
    <${Meter} part=${plain(c.amount) ? plain(c.used) / plain(c.amount) : 0} label=${`${money(c.used, c.unit)} of ${money(c.amount, c.unit)} used`} /><small class="soft">${money(c.used, c.unit)} of ${money(c.amount, c.unit)} used${c.resetsOn ? `, new on ${nearDay(c.resetsOn, today)}` : c.endsOn ? `, until ${nearDay(c.endsOn, today)}` : ''}</small></a></li>`)}</ul></section>`;
}

const HOW = { auto: 'By itself', manual: 'Asked for', connect: 'After connecting', cli: 'From the command line' };
/** A line CostWire could not read, when it has no name of its own. */
const LINE = { entry: 'A charge', source: 'A project or a key', balance: 'A balance', 'top-up': 'An entry of the balance', revenue: 'Income', allowance: 'A limit' };
const RESULT = { ok: ['done', 'good'], partial: ['warning', 'warn'], error: ['critical', 'bad'], cancelled: ['close', 'soft'], busy: ['clock', 'soft'] };

function Reading({ a }) {
  const { state, now } = useApp();
  const [all, setAll] = useState(false);
  if (!a.syncs.length) return null;
  const { automatic, minutes } = state.sync;
  const every = Math.max(minutes, a.about?.minMinutes ?? 0);
  const often = every >= 1440 ? (every >= 2880 ? `every ${Math.round(every / 1440)} days` : 'once a day') : every >= 120 ? `every ${Math.round(every / 60)} hours` : every >= 60 ? 'every hour' : `every ${every} minutes`;
  const what = (s) => (s.message ? s.message : [s.added && count(s.added, 'new line'), s.changed && `${s.changed} changed`, s.removed && `${s.removed} gone`].filter(Boolean).join(', ') || 'Nothing new');
  const gaps = a.gaps.filter((g) => !g.minor);
  const { rejected = [] } = a.syncs.find((s) => s.outcome === 'ok' || s.outcome === 'partial') ?? {}; // the first of them
  return html`<section class="block"><h2>Reading</h2><p class="soft">${a.lastGoodAt ? `Read ${ago(a.lastGoodAt, now)}` : 'Not read yet'}${a.status === 'active' && automatic ? `, ${often} by itself` : a.status === 'active' ? ', only when you ask for it' : ''}.</p>
    ${a.about?.charges && html`<p class="fine-print">${a.about.charges}</p>`}
    <ul class="reads">${(all ? a.syncs : a.syncs.slice(0, 4)).map((s) => { const [icon, tone] = RESULT[s.outcome] ?? RESULT.ok; return html`<li key=${s.startedAt}><span class=${tone}><${Icon} name=${icon} size=${14} /></span><span>${what(s)} <small>${moment(s.startedAt)}. ${HOW[s.trigger] ?? ''}</small></span></li>`; })}</ul>
    ${gaps.length > 0 && html`<${Fold} title=${count(gaps.length, 'thing that was not read', 'things that were not read')}><ul class="bullets">${gaps.map((g) => html`<li key=${g.what}>${g.what}: ${g.why}</li>`)}</ul></${Fold}>`}
    ${a.rejected > 0 && html`<${Fold} title=${`${count(a.rejected, 'line')} that could not be read`}><p class="soft">What ${a.providerName} sent there is not counted, and nothing is guessed in its place.</p><ul class="bullets">${rejected.map((r, i) => html`<li key=${i}>${[r.day && shortDay(r.day), r.item ?? LINE[r.what]].filter(Boolean).join(', ')}: ${r.why}</li>`)}${a.rejected > rejected.length && html`<li>${count(a.rejected - rejected.length, 'more', 'more')}</li>`}</ul></${Fold}>`}
    ${a.revisions.length > 0 && html`<${Fold} title=${count(a.revisions.length, 'day changed later', 'days changed later')}><p class="soft">Providers correct what they reported. CostWire keeps the last answer.</p><ul class="due-list">${a.revisions.slice(0, 12).map((r) => html`<li key=${r.day + r.seenAt} class="row"><span class="soft">${shortDay(r.day)}</span><span class="num push">${money(r.before, r.unit)} → ${money(r.after, r.unit)}</span></li>`)}</ul></${Fold}>`}
    ${a.syncs.length > 4 && html`<p class="more"><button type="button" class="text-quiet" onClick=${() => setAll(!all)}>${all ? 'Fewer' : `The last ${a.syncs.length}`}</button></p>`}</section>`;
}

/** What was read from files: all of it, or the days before the key. */
function Files({ a }) {
  const { can } = useApp();
  const [all, setAll] = useState(false);
  if (!a.imports.length) return null;
  return html`<section class="block"><h2>Files</h2><${FileList} list=${all ? a.imports : a.imports.slice(0, 5)} />
    <p class="more row">${a.imports.length > 5 && html`<button type="button" class="text-quiet" onClick=${() => setAll(!all)}>${all ? 'Fewer' : `All ${a.imports.length}`}</button>`}${can && html`<a href=${href('/accounts/import', { account: a.uid })}>Read another</a>`}</p></section>`;
}

const Fold = ({ title, children }) => html`<details class="fold small-fold"><summary>${title}</summary><div>${children}</div></details>`;

/** What it is read with, what that could do in someone else's hands, and how to end it. */
function Key({ a }) {
  const { can } = useApp();
  const k = a.credential;
  if (!k) return null;
  return html`<section class="block"><h2>Key</h2><dl class="facts-list">
      <dt>Kind</dt><dd>${k.type ?? 'Key'}${k.hint && html`<small>ends in ${k.hint}</small>`}</dd>
      ${k.power && html`<dt>Power</dt><dd><${Power} level=${k.power} /><small>${k.warning}</small></dd>`}
      <dt>Kept in</dt><dd>${k.storeName}<small>${k.name && html`${k.name}. `}${k.storeNote}</small></dd>
      ${a.identity.label && html`<dt>Belongs to</dt><dd>${a.identity.label}</dd>`}
      <dt>Since</dt><dd>${longDay(k.addedAt.slice(0, 10))}</dd></dl>
    <p class="more row">${can && a.about && html`<a href=${href(`/accounts/connect/${a.provider}`, { account: a.uid })}>Replace it</a>`}${k.revoke && html`<a href=${k.revoke} target="_blank" rel="noreferrer">Revoke it at ${a.providerName}<${Icon} name="out" size=${12} class="inline" /></a>`}</p></section>`;
}

function Limits({ a }) {
  if (!a.about || a.status === 'file') return null;
  const { limits, docs, checkedOn, verified, billing } = a.about;
  return html`<section class="block"><h2>${a.providerName}</h2><p class="soft">${BILLING[billing]}. ${verified === 'live' ? 'Tried with a live account.' : 'Built from the official documentation, not yet tried with a live account.'}</p>
    ${limits.length > 0 && html`<${Fold} title="What it cannot tell"><ul class="bullets">${limits.map((t) => html`<li key=${t}>${t}</li>`)}</ul></${Fold}>`}
    <${Fold} title="Where this comes from"><p class="soft">Pages of ${a.providerName} that were read for this, the last time on ${longDay(checkedOn)}:</p><ul class="bullets">${docs.map((d) => html`<li key=${d}><a href=${d} target="_blank" rel="noreferrer">${d.replace(/^https?:\/\/(www\.)?/, '')}</a></li>`)}</ul></${Fold}></section>`;
}

// ---------- Windows ----------

function Edit({ a, onClose }) {
  const { choices } = useApp();
  const options = a.about?.options ?? [];
  const own = options.filter((o) => !a.optionsFrom[o.name]); // the others are decided in the environment
  const low = a.balances[0];
  const form = useForm({ name: a.name, environment: a.environment ?? '', lowBalance: a.lowBalance ?? '', ...Object.fromEntries(options.map((o) => [`option_${o.name}`, o.kind === 'switch' ? a.options[o.name] === 'yes' : a.options[o.name] ?? ''])) });
  const save = (v) => patch(`/accounts/${a.uid}`, {
    name: v.name, environment: v.environment || null, ...(low ? { lowBalance: v.lowBalance === '' ? null : v.lowBalance } : {}),
    ...(own.length ? { options: Object.fromEntries(own.map((o) => [o.name, o.kind === 'switch' ? (v[`option_${o.name}`] ? 'yes' : '') : v[`option_${o.name}`]])) } : {}),
  });
  return html`<${FormDialog} title="Edit account" form=${form} save=${save} done="Saved" onClose=${onClose}>
    <${Text} form=${form} name="name" label="Name" autofocus maxlength="80" />
    <${Pick} form=${form} name="environment" label="Used for" optional options=${[['', 'Not set'], ...choices.environments.map((e) => [e.id, e.name])]} />
    ${low && html`<${Amount} form=${form} name="lowBalance" unit=${null} optional label=${`Warn when less than this is left (${low.unit})`} help=${low.lowIsDefault && low.low ? `Empty means ${money(low.low, low.unit)}.` : null} />`}
    ${options.map((o) => html`<${Option} key=${o.name} form=${form} o=${o} from=${a.optionsFrom[o.name]} />`)}
  </${FormDialog}>`;
}

/** One of the settings a provider needs besides its key. `from` is the variable that decides it, if one does. */
export function Option({ form, o, from }) {
  const name = `option_${o.name}`;
  const rest = { disabled: Boolean(from), help: from ? html`Set by <code>${from}</code>. Change it there.` : o.help };
  if (o.kind === 'switch') return html`<${Check} form=${form} name=${name} label=${o.label} ...${rest} />`;
  if (o.choices) return html`<${Pick} form=${form} name=${name} label=${o.label} ...${rest} options=${[...(o.required ? [] : [['', 'Not set']]), ...o.choices.map((c) => [c.value, c.label])]} />`;
  return html`<${Text} form=${form} name=${name} label=${o.label} ...${rest} optional=${!o.required} placeholder=${o.placeholder} spellcheck="false" autocapitalize="none" />`;
}

function TopUp({ a, onClose }) {
  const { now } = useApp();
  const today = hereDay(now);
  const form = useForm({ kind: 'top_up', amount: '', currency: a.balances[0]?.unit ?? 'USD', at: today, note: '' });
  return html`<${FormDialog} title="Money added" form=${form} submit="Add" done="Added" onClose=${onClose} save=${({ currency, ...v }) => post(`/accounts/${a.uid}/events`, { ...v, unit: currency })}>
    <${Pick} form=${form} name="kind" label="What happened" options=${[['top_up', 'I added money'], ['grant', 'I was given credit'], ['refund', 'Money was paid back to me'], ['expiry', 'Credit expired'], ['adjustment', 'Something else']]} />
    <div class="pair"><${Amount} form=${form} autofocus units=${a.balances.map((b) => b.unit)} /><${Day} form=${form} name="at" label="On" max=${today} /></div>
    <${Text} form=${form} name="note" label="Note" optional maxlength="300" />
  </${FormDialog}>`;
}

function Join({ a, onClose }) {
  const { data } = useData('/accounts', { archived: 1 });
  const same = (data ?? []).filter((x) => x.provider === a.provider && x.uid !== a.uid);
  const form = useForm({ into: '' });
  return html`<${FormDialog} title=${`Join ${a.name} with another account`} form=${form} submit="Join" blocked=${!form.values.into} onClose=${onClose} save=${(v) => post('/accounts/join', { from: a.uid, into: v.into })} done="The two are one account now" onDone=${(r) => go(`/accounts/${r.account}`, { replace: true })}>
    <p class="soft">For two entries that are one account at ${a.providerName}. Both histories become one, with the credits and budgets of both. Days that both have count once. CostWire makes a backup first.</p>
    ${data && !same.length ? html`<p>There is no other ${a.providerName} account here.</p>` : html`<${Pick} form=${form} name="into" label="Keep the name and settings of" options=${[['', 'Choose an account'], ...same.map((x) => [x.uid, x.name])]} />`}
  </${FormDialog}>`;
}

function Disconnect({ a, onClose }) {
  const [run, { busy, error }] = useAction(async () => { const done = await post(`/accounts/${a.uid}/disconnect`); await refresh(); say(andKey(`${a.name} is disconnected`)(done)); onClose(); });
  return html`<${Confirm} title=${`Disconnect ${a.name}?`} yes="Disconnect" danger=${false} busy=${busy} error=${error} onYes=${run} onClose=${onClose}>
    <p>CostWire stops reading it${a.credential?.store === 'env' ? '. Its key stays in the environment until you remove it there' : ' and forgets the key'}. Everything it recorded stays, and you can connect it again later.</p><p>The key itself still works. To end it, revoke it at ${a.providerName}.</p></${Confirm}>`;
}

function Erase({ a, onClose }) {
  const form = useForm({ confirm: '' });
  return html`<${FormDialog} title=${`Erase ${a.name}?`} form=${form} submit="Erase it" blocked=${form.values.confirm !== a.name} onClose=${onClose} save=${(v) => post(`/accounts/${a.uid}/erase`, v)} done=${andKey(`${a.name} was erased`)} onDone=${() => go('/accounts', { replace: true })}>
    <p>This deletes the account with everything it recorded: its charges, balances, credits and budgets. Your totals change, in the past as well.</p>
    <p>CostWire makes a backup first, so you can go back. That file still holds the history, and so do older backups. Delete them too if it should be gone.</p>
    ${a.inEnvironment && html`<${Notice} level="warning">Its key is in the environment, as <code>${a.inEnvironment}</code>. Remove it there first. Otherwise the account comes back with the next reading.</${Notice}>`}
    <p class="soft">To only stop reading it, disconnect it instead.</p>
    <${Text} form=${form} name="confirm" label=${html`Type <strong>${a.name}</strong> to erase it`} autofocus />
  </${FormDialog}>`;
}
