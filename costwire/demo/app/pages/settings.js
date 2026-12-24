// Settings: how CostWire looks, reads, counts and warns, and where it keeps things. A setting is
// saved the moment it is changed.
import { fileAddress, forget, patch, post, refresh, remove } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { ago, bytes, count, longDay, moment } from '../lib/format.js';
import { useAction, useData } from '../lib/hooks.js';
import { cx, html, useEffect, useId, useState } from '../lib/html.js';
import { go, href } from '../lib/router.js';
import { Day, FormDialog, Pick, Select, Text, useForm } from '../ui/form.js';
import { FileTable } from '../ui/files.js';
import { Icon, Logo } from '../ui/icon.js';
import { Confirm, Copy, say } from '../ui/overlay.js';
import { Empty, Notice, Pending, Problem, Segments, Tabs } from '../ui/parts.js';
import { Head, Notices } from '../ui/shell.js';

const PARTS = [['general', 'General'], ['counting', 'Counting'], ['currency', 'Currency'], ['alerts', 'Alerts'], ['data', 'Data and keys'], ['about', 'About']];

export function Settings({ section = 'general' }) {
  const { readOnly } = useApp();
  const View = { general: General, counting: Counting, currency: Currency, alerts: AlertSettings, data: Data, about: About }[section];
  const name = PARTS.find(([id]) => id === section)?.[1];
  return html`<${Head} title="Settings" windowTitle=${name && section !== 'general' ? `${name} settings` : 'Settings'} tabs=${html`<${Tabs} label="Settings" now=${section} tabs=${PARTS.map(([id, text]) => [id, text, href(id === 'general' ? '/settings' : `/settings/${id}`)])} />`} />
    <div class="page settings">
      ${readOnly && section !== 'about' && html`<${Notice}>This is a read-only copy. You can look at the settings, not change them.</${Notice}>`}
      ${View ? html`<${View} />` : html`<${Empty} title="There are no settings here" actions=${html`<a class="button edge" href=${href('/settings')}>All settings</a>`} />`}
    </div>`;
}

// ---------- Pieces ----------

/** A setting shows what was chosen while that is still on its way: [value, set, error]. */
function useSetting(value, change) {
  const [next, setNext] = useState(undefined);
  const [run, { error }] = useAction(async (v) => {
    try {
      await patch('/settings', change(v));
      await refresh();
      say('Saved');
    } finally {
      setNext(undefined);
    }
  });
  return [next === undefined ? value : next, (v) => { setNext(v); run(v); }, error];
}

const Wrong = ({ error, id }) => error && html`<p id=${id} class="wrong" role="alert"><${Icon} name="critical" size=${14} />${error.message}</p>`;

/** One setting: what it is, what it does, and the control for it. `children` gets what names it. */
function Setting({ name, help, error, children, under }) {
  const id = useId();
  return html`<div class="setting"><div class="setting-what"><h3 id=${id}>${name}</h3>${help && html`<p id=${`${id}-help`} class="help">${help}</p>`}</div>
    <div class="setting-does">${children({ 'aria-labelledby': id, 'aria-describedby': help ? `${id}-help` : undefined })}<${Wrong} error=${error} /></div>${under}</div>`;
}

const Switch = ({ on, set, disabled, ...rest }) => html`<input type="checkbox" role="switch" class="switch" checked=${on} disabled=${disabled} onChange=${(e) => set(e.target.checked)} ...${rest} />`;

/** One of a few that need a sentence each. */
function Choice({ label, options, value, onChange, disabled }) {
  const name = useId();
  return html`<fieldset class="choice" disabled=${disabled}><legend class="hear">${label}</legend>${options.map(([id, title, help]) => html`<label key=${id} class="check"><input type="radio" name=${name} value=${id} checked=${value === id} onChange=${() => onChange(id)} /><span><strong>${title}</strong> <span class="help">${help}</span></span></label>`)}</fieldset>`;
}

/** A whole number with what it counts. Saved when the field is left, or with Enter. */
function Number_({ value, set, unit, min, max, disabled, error, ...rest }) {
  const id = useId();
  const [typed, type] = useState(String(value));
  useEffect(() => type(String(value)), [value]);
  return html`<span class="counted"><input class="input num" type="number" inputmode="numeric" min=${min} max=${max} value=${typed} disabled=${disabled} aria-invalid=${error ? 'true' : undefined} aria-errormessage=${error ? id : undefined} onInput=${(e) => type(e.target.value)} onChange=${(e) => e.target.value !== String(value) && set(e.target.value)} ...${rest} /><span>${unit}</span></span><${Wrong} id=${id} error=${error} />`;
}

// ---------- General ----------

const EVERY = [[0, 'Only when I ask'], [15, 'Every 15 minutes'], [30, 'Every 30 minutes'], [60, 'Every hour'], [180, 'Every 3 hours'], [360, 'Every 6 hours'], [720, 'Twice a day'], [1440, 'Once a day']];

const themeNow = () => { try { return localStorage.getItem('costwire:theme') ?? 'system'; } catch { return 'system'; } };

function Theme() {
  const [theme, setTheme] = useState(themeNow);
  const choose = (next) => {
    setTheme(next);
    document.querySelector('meta[name="color-scheme"]').content = next === 'system' ? 'light dark' : next;
    try {
      if (next === 'system') localStorage.removeItem('costwire:theme');
      else localStorage.setItem('costwire:theme', next);
    } catch {
      // Storage is switched off: it stays like this until the page is closed.
    }
  };
  return html`<${Setting} name="Appearance" help="Kept in this browser.">${() => html`<${Segments} label="Appearance" value=${theme} options=${[['system', 'Like the system'], ['light', 'Light'], ['dark', 'Dark']]} onChange=${choose} />`}</${Setting}>`;
}

function General() {
  const { state, can } = useApp();
  const { settings: s, sync } = state;
  const [minutes, setMinutes, wrongMinutes] = useSetting(s.sync.minutes, (v) => ({ syncMinutes: Number(v) }));
  const [own, setOwn, wrongOwn] = useSetting(s.autoProjects, (v) => ({ autoProjects: v }));
  const [revenue, setRevenue, wrongRevenue] = useSetting(s.revenue, (v) => ({ revenue: v }));
  const fixed = s.sync.fixedByEnvironment;
  const list = EVERY.some(([n]) => n === minutes) ? EVERY : [...EVERY, [minutes, `Every ${count(minutes, 'minute')}`]].sort((a, b) => a[0] - b[0]);
  const next = sync.nextAt && Math.max(0, Math.round((Date.parse(sync.nextAt) - Date.parse(state.now)) / 60_000));
  return html`<section class="setting-list"><h2 class="hear">General</h2>
    <${Theme} />
    <${Setting} name="Read accounts" error=${wrongMinutes} help=${fixed ? html`Set by <code>SYNC_INTERVAL_MINUTES</code>. Change it there.` : html`Only while CostWire is running. A provider that asks for a longer pause gets it.${next !== null && !sync.running && html` Next time ${next ? `in ${count(next, 'minute')}` : 'in a moment'}.`}`}>${(p) => html`<${Select} ...${p} disabled=${!can || fixed} value=${String(minutes)} options=${list.map(([n, text]) => [String(n), text])} onChange=${(v) => setMinutes(Number(v))} />`}</${Setting}>
    <${Setting} name="Create projects automatically" error=${wrongOwn} help="When a provider names a project, CostWire makes one with that name. The same name at two providers becomes one project. Switched off, costs wait under Unassigned until you say whose they are.">${(p) => html`<${Switch} ...${p} on=${own} set=${setOwn} disabled=${!can} />`}</${Setting}>
    <${Setting} name="Show revenue" error=${wrongRevenue} help="What projects earn, next to what they cost. It stays out of sight until there is some.">${() => html`<${Segments} label="Show revenue" value=${revenue} options=${[['auto', 'When there is some'], ['on', 'Always'], ['off', 'Never']]} onChange=${setRevenue} disabled=${!can} />`}</${Setting}>
    <${SignedIn} />
  </section>`;
}

/** Only for a dashboard behind an access token. */
function SignedIn() {
  const { data } = useData('/session');
  const [leave, { busy, error }] = useAction(async () => { await remove('/session'); await forget(); });
  return data?.needsToken && html`<${Setting} name="This browser" error=${error} help="It entered the access token of this dashboard and may look for 30 days.">${(p) => html`<button type="button" class="button edge" aria-describedby=${p['aria-describedby']} disabled=${busy} onClick=${() => leave()}>Sign out</button>`}</${Setting}>`;
}

// ---------- Counting ----------

function Counting() {
  const { state, choices, can } = useApp();
  const { view } = state.settings;
  const [method, setMethod, wrongMethod] = useSetting(view.method, (v) => ({ view: { method: v } }));
  const [expenses, setExpenses, wrongExpenses] = useSetting(view.expenses, (v) => ({ view: { expenses: v } }));
  return html`<div class="setting-list">
    <section><h2>How the rest of the month is estimated</h2>
      <${Choice} label="How the rest of the month is estimated" value=${method} disabled=${!can} onChange=${setMethod} options=${choices.methods.map((m) => [m.id, m.name, m.detail])} /><${Wrong} error=${wrongMethod} />
      <p class="help">What was spent so far, plus this average for every day that is left, plus fixed costs that are still due.</p></section>
    <section><h2>When fixed costs count</h2>
      <${Choice} label="When fixed costs count" value=${expenses} disabled=${!can} onChange=${setExpenses} options=${[
        ['charged', 'On the day they are charged', 'A year paid in March is in March. This is what leaves your bank account.'],
        ['spread', 'Evened out', 'A year paid in March is one twelfth in every month. This is what a month costs you.'],
      ]} /><${Wrong} error=${wrongExpenses} />
      <p class="help">Never both at once. Every page and report uses the same choice, and a report can use the other one.</p></section>
    <section><h2>What always holds</h2><ul class="bullets">
      <li>Buying credit is not spending. What is used up from it is.</li>
      <li>A credit lowers the bill it belongs to, and never below zero.</li>
      <li>A day is the billing day of the provider, usually in UTC.</li>
      <li>Two currencies are never added up without a rate, and you can see which one was used.</li>
      <li>What is not known is named. It is never counted as zero.</li></ul></section>
  </div>`;
}

// ---------- Currency ----------

const COMMON = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'JPY', 'CNY', 'INR', 'KRW', 'SGD', 'HKD', 'BRL', 'MXN', 'TRY', 'ILS', 'ZAR', 'NZD', 'THB', 'IDR', 'MYR', 'PHP'];

function Currency() {
  const { state, can, demo } = useApp();
  const page = useData('/rates');
  const rates = page.data;
  const { view } = state.settings;
  const [currency, setCurrency, wrongCurrency] = useSetting(view.currency ?? '', (v) => ({ view: { currency: v || null } }));
  const [source, setSource, wrongSource] = useSetting(view.rates, (v) => ({ view: { rates: v } }));
  const [check, checking] = useAction(async () => { await post('/rates/refresh'); await refresh(); });
  const [adding, setAdding] = useState(false);
  const [drop, dropping] = useAction(async (r) => {
    await remove(`/rates/${r.base}/${r.quote}/${r.day}`);
    await refresh();
    say('Rate removed', { text: 'Undo', run: async () => { await post('/rates', r); await refresh(); } });
  });
  const bank = source === 'ecb';
  return html`<div class="setting-list">
    <section><h2 class="hear">Currency</h2>
      <${Setting} name="Show everything in" error=${wrongCurrency} help="Without a choice every currency keeps its own total. With one, each amount is converted with the rate of its own day.">${(p) => html`<${Select} ...${p} disabled=${!can} value=${currency} onChange=${setCurrency} options=${[['', 'Every currency by itself'], ...[...new Set([...(currency ? [currency] : []), ...(rates?.used ?? []), ...COMMON])].map((c) => [c, c])]} />`}</${Setting}></section>
    ${currency && html`<section><h2>Where the rates come from</h2>
      <${Pending} of=${page}>${() => html`<${Choice} label="Where the rates come from" value=${source} disabled=${!can} onChange=${setSource} options=${rates.sources.map((s) => [s.id, s.name, s.about])} />`}</${Pending}><${Wrong} error=${wrongSource} />
      ${bank && rates && html`<div class="row wrap">${can && !demo && html`<button type="button" class="button edge small" disabled=${checking.busy} onClick=${() => check()}>${checking.busy ? 'Asking…' : 'Ask now'}</button>`}<span class="help">${demo ? 'The demo asks nobody, so it uses its own rates.' : rates.checkedAt ? `Asked ${ago(rates.checkedAt, state.now)}.` : 'Not asked yet.'}</span></div>`}
      ${(rates?.error || checking.error) && html`<${Problem} error=${checking.error ?? { message: `The rates could not be read: ${rates.error}` }} />`}
      ${rates?.missing.length > 0 && html`<${Notice} level="warning">There is no rate for ${rates.missing.join(', ')}. Amounts in ${rates.missing.length === 1 ? 'it' : 'them'} are shown on their own${bank ? '. The European Central Bank does not have every currency; your own rates can' : ''}.</${Notice}>`}</section>`}
    ${rates && currency && bank && html`<${Latest} list=${rates.latest.filter((r) => r.source === 'ecb')} />`}
    ${rates && (!bank || rates.manual.length > 0) && html`<section><div class="block-head"><h2>Your own rates</h2>${can && html`<button type="button" class="button edge small push" onClick=${() => setAdding(true)}><${Icon} name="plus" size=${13} />Add a rate</button>`}</div>
      ${rates.manual.length ? html`<div class="table-box narrow"><table class="table dense"><thead><tr><th scope="col">Rate</th><th scope="col">Counts from</th><th scope="col" class="actions"><span class="hear">Remove</span></th></tr></thead>
        <tbody>${rates.manual.map((r) => html`<tr key=${`${r.base}${r.quote}${r.day}`}><td class="num">1 ${r.base} = <strong>${r.rate}</strong> ${r.quote}</td><td class="soft">${longDay(r.day)}</td><td class="actions">${can && html`<button type="button" class="icon-button small" aria-label=${`Remove the rate of ${r.base} and ${r.quote} from ${longDay(r.day)}`} data-tip="Remove" onClick=${() => drop(r)}><${Icon} name="close" size=${14} /></button>`}</td></tr>`)}</tbody></table></div>`
      : html`<p class="soft">There are none yet. A rate counts from its day until the next one.</p>`}
      <${Problem} error=${dropping.error} /></section>`}
    ${adding && html`<${AddRate} currency=${currency} used=${rates.used} today=${state.today} onClose=${() => setAdding(false)} />`}
  </div>`;
}

const Latest = ({ list }) => (list.length ? html`<section><h2>Latest rates</h2><div class="table-box narrow"><table class="table dense"><thead><tr><th scope="col">Rate</th><th scope="col">Of</th></tr></thead>
  <tbody>${list.map((r) => html`<tr key=${`${r.base}${r.quote}`}><td class="num">1 ${r.base} = <strong>${r.rate}</strong> ${r.quote}</td><td class="soft">${longDay(r.day)}</td></tr>`)}</tbody></table></div></section>` : null);

function AddRate({ currency, used, today, onClose }) {
  const quote = currency || 'USD';
  const form = useForm({ base: used.find((c) => c !== quote) ?? (quote === 'EUR' ? 'USD' : 'EUR'), quote, rate: '', day: `${today.slice(0, 7)}-01` });
  const all = [...new Set([...used, ...COMMON])].map((c) => [c, c]);
  const v = form.values;
  return html`<${FormDialog} title="Add a rate" form=${form} submit="Add" done="Rate added" save=${(x) => post('/rates', x)} onClose=${onClose}>
    <div class="pair three"><${Pick} form=${form} name="base" label="One" options=${all} /><${Text} form=${form} name="rate" label="Is worth" inputmode="decimal" autofocus /><${Pick} form=${form} name="quote" label="In" options=${all} /></div>
    <${Day} form=${form} name="day" label="Counts from" help=${`Until you add another rate for ${v.base} and ${v.quote}.`} />
  </${FormDialog}>`;
}

// ---------- Alerts ----------

function AlertSettings() {
  const { state, choices, can } = useApp();
  const { alerts } = state.settings;
  const [level, setLevel, wrongLevel] = useSetting(alerts.sensitivity, (v) => ({ alerts: { sensitivity: v } }));
  const [off, setOff, wrongOff] = useSetting(alerts.off, (v) => ({ alerts: { off: v } }));
  const [, setRunway, wrongRunway] = useSetting(alerts.runwayDays, (v) => ({ alerts: { runwayDays: v } }));
  const [, setQuota, wrongQuota] = useSetting(alerts.quotaPercent, (v) => ({ alerts: { quotaPercent: v } }));
  const [, setRenewal, wrongRenewal] = useSetting(alerts.renewalDays, (v) => ({ alerts: { renewalDays: v } }));
  // A number that was refused stays in its field, next to what is wrong with it.
  const limits = {
    balance: ['Less than', alerts.runwayDays, setRunway, 'days left', 1, 90, wrongRunway],
    quota: ['From', alerts.quotaPercent, setQuota, '% used', 10, 100, wrongQuota],
    renewal: ['Up to', alerts.renewalDays, setRenewal, 'days ahead', 1, 90, wrongRenewal],
  };
  const about = { spike: 1, step: 1, quiet: 1 };
  return html`<div class="setting-list">
    <section><h2 class="hear">How much to mention</h2>
      <${Setting} name="How much to mention" error=${wrongLevel} help=${{ low: 'Only when something is far from the usual.', normal: 'When something is clearly different from the usual.', high: 'Small changes as well.' }[level]}>${() => html`<${Segments} label="How much to mention" value=${level} options=${[['low', 'Little'], ['normal', 'Normal'], ['high', 'A lot']]} onChange=${setLevel} disabled=${!can} />`}</${Setting}></section>
    <section><h2>What to look for</h2>
      <ul class="kinds">${choices.alerts.map(({ id, name }) => {
        const on = !off.includes(id);
        const [before, value, set, after, min, max, wrong] = limits[id] ?? [];
        return html`<li key=${id} class=${cx(!on && 'is-off')}><label for=${`kind-${id}`}>${name}${about[id] && html`${' '}<span class="help">Follows the choice above</span>`}</label>
          ${before && html`<div class="limit"><span>${before}</span><${Number_} value=${value} set=${set} unit=${after} min=${min} max=${max} error=${wrong} disabled=${!can || !on} aria-label=${`${name}: ${before.toLowerCase()} how many ${after}`} /></div>`}
          <${Switch} id=${`kind-${id}`} on=${on} set=${(yes) => setOff(yes ? off.filter((k) => k !== id) : [...off, id])} disabled=${!can} /></li>`;
      })}</ul><${Wrong} error=${wrongOff} />
      <p class="help">A single account can have its own limit for its balance, on the page of the account. Alerts stay in this window: CostWire sends nothing to anyone.</p></section>
  </div>`;
}

// ---------- Data and keys ----------

function Data() {
  const { state, demo, readOnly } = useApp();
  if (demo) return html`<${Empty} title="The demo keeps nothing" actions=${html`<a class="button edge" href=${href('/reports/records')}>All charges as a report</a>`}>It lives in memory and is gone when CostWire stops. In your own CostWire this page shows the folder with your data, your backups, and where your keys are.</${Empty}>`;
  if (readOnly || !state.data) return html`<${Empty} title="Not in this copy">Where things are kept is only shown on the computer they are on.</${Empty}>`;
  return html`<div class="setting-list"><${Folder} data=${state.data} /><${Keys} /><${Files} /><${Backups} /></div>`;
}

function Folder({ data }) {
  return html`<section><h2>Where everything is</h2>
    <div class="path"><code>${data.folder}</code><${Copy} text=${data.folder} label="Copy the path" /></div>
    ${data.moveTo ? html`<${Notice} level="warning"><div><strong>This is inside the folder of the program</strong><p class="soft">CostWire 0.1.0 kept its data here. Before you delete or replace that folder, stop CostWire and move everything in here to:</p>
      <div class="path"><code>${data.moveTo}</code><${Copy} text=${data.moveTo} label="Copy the path to move to" /></div></div></${Notice}>`
      : html`<p class="help">${bytes(data.bytes)}. It stays when you update or remove CostWire. To remove your data as well, stop CostWire and delete this folder.</p>`}</section>`;
}

function Keys() {
  const { state, can } = useApp();
  const page = useData('/accounts');
  const [protect, { busy, error }] = useAction(async () => {
    const { moved } = await post('/keys/protect');
    await refresh();
    say(`${count(moved, 'key is', 'keys are')} encrypted now`);
  });
  const held = (page.data ?? []).filter((a) => a.credential);
  const places = [...Map.groupBy(held, (a) => a.credential.store)].map(([store, list]) => ({ store, list, ...list[0].credential }));
  const offer = state.notices.some((n) => n.action?.do === 'protect_keys') || places.some((p) => p.store === 'file');
  return html`<section><h2>Your keys</h2><${Notices} kind="loose_keys" />
    ${!held.length ? html`<p class="soft">There are none yet.</p>` : html`<ul class="places">${places.map((p) => html`<li key=${p.store} class=${cx(p.store === 'file' && 'open')}><${Icon} name=${p.encrypted ? 'lock' : p.store === 'env' ? 'terminal' : 'warning'} /><div><strong>${p.storeName}</strong> <span class="quiet">${count(p.list.length, 'key')}</span><small>${p.storeNote}</small></div>
      ${p.store === 'file' && offer && can && html`<button type="button" class="button edge small push" disabled=${busy} onClick=${() => protect()}>${busy ? 'Encrypting…' : 'Encrypt them'}</button>`}</li>`)}</ul>`}
    <${Problem} error=${error} />
    <p class="help">No page, export, log or backup has a key in it. A key can only be replaced or removed, on the page of its account.</p></section>`;
}

/** Charges that came from files, each with a way to take it out again. */
function Files() {
  const { data } = useData('/imports');
  if (!data?.length) return null;
  return html`<section><div class="block-head"><h2>Files that were read</h2><a class="button edge small push" href=${href('/accounts/import')}>Read a file</a></div>
    <${FileTable} list=${data} />
    <p class="help">CostWire keeps their lines, not the files. Taking one out changes every total back to what it was without it.</p></section>`;
}

function Backups() {
  const { can } = useApp();
  const page = useData('/backups');
  const [restoring, setRestoring] = useState(null);
  const [all, setAll] = useState(false);
  const [make, making] = useAction(async () => { await post('/backups'); await refresh(); say('Backup made'); });
  const list = page.data ?? [];
  const shown = all ? list : list.slice(0, 8);
  return html`<section><div class="block-head"><h2>Backups</h2>${can && html`<button type="button" class="button edge small push" disabled=${making.busy} onClick=${() => make()}>${making.busy ? 'Copying…' : 'Make one now'}</button>`}</div>
    <${Problem} error=${making.error} />
    <${Pending} of=${page}>${() => (list.length ? html`<div class="table-box narrow"><table class="table"><thead><tr><th scope="col">Made</th><th scope="col">Why</th><th scope="col" class="n hide-3">Size</th><th scope="col" class="actions"><span class="hear">Actions</span></th></tr></thead>
      <tbody>${shown.map((b) => html`<tr key=${b.name}><td class="nowrap">${moment(b.at)}</td><td class="soft">${b.why}</td><td class="n soft hide-3">${bytes(b.bytes)}</td>
        <td class="actions"><span class="row tight"><a class="icon-button" href=${fileAddress(`/backups/${encodeURIComponent(b.name)}/file`)} download aria-label=${`Save the backup of ${moment(b.at)}`} data-tip="Save a copy"><${Icon} name="download" size=${14} /></a>${can && html`<button type="button" class="button plain small" onClick=${() => setRestoring(b)}>Go back to it</button>`}</span></td></tr>`)}</tbody></table></div>
      ${list.length > shown.length && html`<p class="more"><button type="button" class="text-quiet" onClick=${() => setAll(true)}>Show ${list.length - shown.length} more</button></p>`}` : html`<p class="soft">There are none yet. CostWire makes one every week while it runs, before it erases or joins accounts, and before an update that changes how the data is stored.</p>`)}</${Pending}>
    <p class="help">A backup has every amount, project and setting, and no keys. CostWire makes one every week while it runs and keeps the last four of those. They are in the folder above, so keep a copy somewhere else as well.</p>
    ${restoring && html`<${Restore} backup=${restoring} onClose=${() => setRestoring(null)} />`}</section>`;
}

function Restore({ backup, onClose }) {
  const [run, { busy, error }] = useAction(async () => {
    const done = await post(`/backups/${encodeURIComponent(backup.name)}/restore`);
    onClose();
    await forget();
    go('/');
    say(`Back to ${moment(backup.at)}: ${count(done.accounts, 'account')}, ${count(done.charges, 'charge')}${done.aside ? '. The damaged data is kept in the data folder.' : ''}`);
  });
  return html`<${Confirm} title=${`Go back to ${moment(backup.at)}?`} yes=${busy ? 'Going back…' : 'Go back'} danger=${false} busy=${busy} error=${error} onYes=${() => run()} onClose=${onClose}>
    <p>Everything you see becomes what it was then: charges, projects, budgets, fixed costs and settings.</p>
    <p>What is here now is copied first, so you can come back to it. Keys stay where they are. An account you connected after that day has to be connected again.</p></${Confirm}>`;
}

// ---------- About ----------

const HOME = 'https://github.com/ExtraHighEffort-Labs/costwire';

function About() {
  const { state } = useApp();
  return html`<div class="setting-list">
    <section class="about"><${Logo} size=${32} /><div><h2>CostWire ${state.version}</h2><p class="soft">What your AI and cloud services cost, per project. Free and open source, under the Apache License 2.0.</p>
      <p class="row wrap links">${[['Source and guide', HOME], ['Report a problem', `${HOME}/issues`], ['Made with', `${HOME}/blob/prod/THIRD-PARTY-NOTICES.md`]].map(([text, to]) => html`<a key=${to} href=${to} target="_blank" rel="noreferrer">${text}</a>`)}</p></div></section>
    <section><h2>What leaves this computer</h2><ul class="bullets">
      <li>Questions to the providers you connected, with the key you gave for each of them.</li>
      <li>Questions for exchange rates to the European Central Bank, only when you show everything in one currency with its rates.</li></ul>
      <p class="help">That is all. There is no account, no telemetry and no check for updates. This page loads nothing from the internet.</p></section>
    <section><h2>Keyboard</h2><dl class="keys"><dt><kbd>Ctrl</kbd> or <kbd>⌘</kbd> <kbd>K</kbd></dt><dd>Go to any page, project or account</dd><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Read a chart day by day, after moving to it with <kbd>Tab</kbd></dd><dt><kbd>Esc</kbd></dt><dd>Close a menu or a window</dd></dl></section>
    <p class="help">Names and logos of providers belong to their owners. CostWire is not made or approved by any of them.</p>
  </div>`;
}
