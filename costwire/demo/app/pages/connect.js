// Connecting an account. First what a key is, what it could do and where it ends up, then the key.
// Paste what you have and CostWire finds out what it is, or choose a provider and be shown the way.
import { post, refresh } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { count, longDay, mainUnit, money, nearDay } from '../lib/format.js';
import { useAction, useData, useSettled } from '../lib/hooks.js';
import { cx, html, useEffect, useMemo, useState } from '../lib/html.js';
import { hold, take } from '../lib/pasted.js';
import { go, href, useRoute } from '../lib/router.js';
import { BILLING, Power, useReading } from '../ui/account.js';
import { fit } from '../ui/find.js';
import { Errors, Field, Pick, Text, useForm } from '../ui/form.js';
import { Icon, Mark } from '../ui/icon.js';
import { Copy, Hint } from '../ui/overlay.js';
import { Empty, Notice, Pending, Segments } from '../ui/parts.js';
import { Head, Notices } from '../ui/shell.js';
import { listed } from '../ui/spend.js';
import { Option } from './account.js';

const CATEGORIES = [['ai', 'AI'], ['cloud', 'Cloud'], ['hosting', 'Hosting and databases'], ['messaging', 'Email and messages'], ['payments', 'Payments'], ['developer', 'Developer tools']];

/** What a provider can tell, in a few words. */
function tells({ can }) {
  const parts = [];
  const by = can.splitBy.length ? ` by ${listed(can.splitBy.slice(0, 2))}` : '';
  if (can.spend === 'reported' || can.spend === 'allocated') parts.push(`spend${by}`);
  if (can.spend === 'estimated') parts.push(by ? `estimated spend${by}` : 'spend worked out from its balance');
  if (can.usage) parts.push(`${can.usage}${can.spend === 'none' ? by : ''}`);
  if (can.balance && !(can.spend === 'estimated' && !by)) parts.push('balance');
  if (can.quota) parts.push('limits');
  if (can.revenue) parts.push('income and fees');
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A field that hides what is in it, without making the browser think it is the password of a website. */
export function Secret({ area, ...props }) {
  const [shown, setShown] = useState(false);
  const masks = useMemo(() => CSS.supports('-webkit-text-security', 'disc'), []);
  const all = { ...props, class: cx('input key', !shown && 'masked'), autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: false };
  return html`<span class="with-end">${area ? html`<textarea rows="3" ...${all}></textarea>` : html`<input type=${masks || shown ? 'text' : 'password'} ...${all} />`}
    <button type="button" class="icon-button" aria-label="Show what is in the field" aria-pressed=${String(shown)} data-tip=${shown ? 'Hide' : 'Show'} onClick=${() => setShown(!shown)}><${Icon} name=${shown ? 'hide' : 'show'} size=${15} /></button></span>`;
}

/** Cut what was found out of the text it was found in. */
const cutOut = (text, found) => {
  const values = {};
  const options = {};
  for (const p of found.parts) (p.field ? values : options)[p.field ?? p.option] = text.slice(p.from, p.to);
  return { provider: found.provider, type: found.type, name: found.ref ? `${found.name} ${found.ref.toLowerCase().replaceAll('_', ' ')}` : '', values, options };
};

// ---------- What do you have? ----------

export function Connect() {
  const { can, demo } = useApp();
  const catalog = useData('/providers');
  const accounts = useData('/accounts');
  return html`<${Head} title="Connect an account" back=${['Accounts', '/accounts']} />
    <div class="page">${demo ? html`<${Notice}>The demo never talks to a provider, so nothing can be connected in it. You can look at how it works for each of them.</${Notice}>` : can ? html`<${Paste} providers=${catalog.data?.providers ?? []} />` : html`<${Notice}>This is a read-only copy. Accounts are connected on the computer it runs on.</${Notice}>`}
      <${Pending} of=${catalog}>${() => html`<${Catalog} providers=${catalog.data.providers} accounts=${accounts.data ?? []} />`}</${Pending}></div>`;
}

function Paste({ providers }) {
  const [text, setText] = useState('');
  const settled = useSettled(text, 180);
  const [answer, setAnswer] = useState(null);
  const [states, setStates] = useState({});
  const [look, { error }] = useAction(async (value) => { const found = await post('/accounts/recognize', { text: value }); setAnswer({ text: value, ...found }); setStates({}); });
  useEffect(() => { if (settled.trim()) look(settled); else setAnswer(null); }, [settled]);
  const now = answer && answer.text === text ? answer : null;
  const open = (f) => { hold(cutOut(now.text, f)); go(`/accounts/connect/${f.provider}`); };
  const put = (key, state) => setStates((old) => ({ ...old, [key]: state }));
  const ready = now?.found.filter((f) => !f.missing.length && !f.problem) ?? [];
  const connectAll = async () => {
    for (const f of ready) {
      const key = `${f.provider} ${f.ref}`;
      if (states[key]?.done) continue;
      put(key, { busy: true });
      const { name, provider, values, options } = cutOut(now.text, f);
      try {
        const { account } = await post('/accounts', { provider, values, options, name: name || undefined });
        put(key, { done: account });
      } catch (err) {
        put(key, { error: err });
      }
      await refresh();
    }
  };
  const busy = Object.values(states).some((s) => s.busy);
  const wayOf = (f) => providers.find((p) => p.id === f.provider)?.ways.find((w) => w.type === f.type);
  return html`<section class="paste"><label for="paste" class="label">Paste a key, or the lines of a .env file</label>
    <${Secret} area id="paste" value=${text} onInput=${(e) => setText(e.target.value)} aria-describedby="paste-help" />
    <p id="paste-help" class="help">CostWire tells from its shape which provider a key belongs to. It stays on this computer until you connect it.</p>
    <div aria-live="polite">${error && html`<p class="wrong">${error.message}</p>`}
      ${now && !now.found.length && html`<p class="soft">This does not look like a key CostWire knows. Choose the provider below and paste it there.</p>`}
      ${now?.found.length > 0 && html`<ul class="found">${now.found.map((f) => {
        const s = states[`${f.provider} ${f.ref}`] ?? {};
        const way = wayOf(f);
        return html`<li key=${f.provider + f.ref}><${Mark} provider=${f.provider} /><div><strong>${f.name}</strong> <span class="quiet">${f.type}${f.ref && `, ${f.ref.toLowerCase().replaceAll('_', ' ')}`}</span>
          <small class=${cx(s.error && 'bad', f.problem && 'warn')}>${s.error?.message ?? f.problem ?? (f.missing.length ? 'One more thing is needed' : s.done ? 'Connected. It is being read now.' : s.busy ? 'Asking the provider…' : 'Ready to connect')}</small>
          ${way && !s.done && html`<small><${Power} level=${way.power} />. ${way.warning}</small>`}</div>
          <span class="push">${s.done ? html`<a class="button edge small" href=${href(`/accounts/${s.done}`)}>Open</a>` : (now.found.length === 1 || f.missing.length || f.problem || s.error) && html`<button type="button" class=${cx('button small', now.found.length === 1 ? 'main' : 'edge')} disabled=${busy} onClick=${() => open(f)}>${s.error ? 'Look into it' : 'Continue'}</button>`}</span></li>`;
      })}</ul>
      ${now.found.length > 1 && ready.length > 0 && html`<div class="form-foot"><button type="button" class="button main" disabled=${busy || ready.every((f) => states[`${f.provider} ${f.ref}`]?.done)} onClick=${connectAll}>${busy ? 'Connecting…' : `Connect ${ready.length === now.found.length ? 'all' : 'these'} ${ready.length}`}</button><span class="quiet">Each key is kept encrypted when this computer can do that.</span></div>`}
      ${now.unknown > 0 && html`<p class="help">${count(now.unknown, 'value')} in this text ${now.unknown === 1 ? 'belongs' : 'belong'} to nothing CostWire reads.</p>`}`}</div>
  </section>`;
}

function Catalog({ providers, accounts }) {
  const [typed, setTyped] = useState('');
  const shown = providers.filter((p) => !typed.trim() || fit(`${p.name} ${p.id} ${CATEGORIES.find(([id]) => id === p.category)?.[1]}`, typed) !== null);
  const used = (id) => accounts.filter((a) => a.provider === id && (a.status === 'active' || a.status === 'paused')).length;
  return html`<section class="block"><div class="block-head"><h2>Choose a provider</h2><input class="input find push" type="search" placeholder="Find a provider" aria-label="Find a provider" value=${typed} onInput=${(e) => setTyped(e.target.value)} /></div>
    ${CATEGORIES.map(([id, name]) => {
      const list = shown.filter((p) => p.category === id);
      return list.length > 0 && html`<div key=${id} class="catalog"><h3>${name}</h3><ul>${list.map((p) => html`<li key=${p.id}><a href=${href(`/accounts/connect/${p.id}`)}><${Mark} provider=${p.id} /><span><strong>${p.name}</strong>${used(p.id) > 0 && html` <span class="quiet">${used(p.id) === 1 ? 'connected' : `${used(p.id)} connected`}</span>`}<small>${tells(p)}</small></span></a></li>`)}</ul></div>`;
    })}
    ${!shown.length && html`<p class="soft">No provider by that name.</p>`}
    <p class="soft after-catalog">Not in the list? <a href=${href('/accounts/import')}>Read the CSV of its billing page</a>, or <a href=${href('/costs', { add: 1 })}>add what it costs by hand</a>, once or every month.</p></section>`;
}

// ---------- One provider ----------

export function ConnectProvider({ provider: id }) {
  const { query } = useRoute();
  const catalog = useData('/providers');
  const target = useData(query.account ? `/accounts/${query.account}` : null);
  const accounts = useData('/accounts', { archived: 1 });
  const p = catalog.data?.providers.find((x) => x.id === id);
  const back = query.account ? [target.data?.name ?? 'Account', `/accounts/${query.account}`] : ['Connect', '/accounts/connect'];
  return html`<${Head} title=${query.account ? `Another key for ${target.data?.name ?? '…'}` : p?.name ?? 'Connect'} back=${back} lead=${p && html`<${Mark} provider=${id} />`} />
    <div class="page"><${Pending} of=${catalog}>${() => (p ? html`<${Way} key=${id} p=${p} catalog=${catalog.data} target=${query.account ? target.data : null} accounts=${accounts.data ?? []} wait=${Boolean(query.account) && !target.data} />`
      : html`<${Empty} title="CostWire cannot connect to this" actions=${html`<a class="button edge" href=${href('/accounts/connect')}>All providers</a>`}>${catalog.data.retired.find((r) => r.id === id)?.why}</${Empty}>`)}</${Pending}></div>`;
}

const initial = (p, held, target) => ({
  ...Object.fromEntries(p.ways.flatMap((w) => w.fields.map((f) => [f.name, held?.values[f.name] ?? '']))),
  ...Object.fromEntries(p.options.map((o) => { const value = held?.options[o.name] ?? target?.options[o.name] ?? ''; return [`option_${o.name}`, o.kind === 'switch' ? /^(y|yes|true|on|1)$/i.test(value) : value]; })),
  name: held?.name ?? '', environment: '', store: '',
});

/** What an account is called when nobody gives it a name: after its provider, with a number if that is taken. */
function usualName(p, accounts) {
  const taken = new Set(accounts.map((a) => a.name.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? p.name : `${p.name} ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

function Way({ p, catalog, target, accounts, wait }) {
  const { can, demo, choices, state } = useApp();
  const [held] = useState(() => take(p.id));
  const [type, setType] = useState(held?.type ?? p.ways[0].type);
  const [done, setDone] = useState(null);
  const way = p.ways.find((w) => w.type === type) ?? p.ways[0];
  const form = useForm(initial(p, held, target));
  const { values: v } = form;
  const stores = catalog.stores.filter((s) => s.available);
  const store = stores.find((s) => s.id === (v.store || catalog.default)) ?? null;
  const [send, { busy, error }, clear] = useAction(async (answer) => {
    const result = await post('/accounts', {
      provider: p.id, values: Object.fromEntries(way.fields.map((f) => [f.name, v[f.name]])),
      options: Object.fromEntries(p.options.map((o) => [o.name, o.kind === 'switch' ? (v[`option_${o.name}`] ? 'yes' : '') : v[`option_${o.name}`]])),
      name: v.name || undefined, environment: v.environment || undefined, store: v.store || undefined, account: target?.uid, answer,
    });
    form.setAll(initial(p, null, null)); // the key is where it belongs now, and nowhere else
    setDone(result);
    await refresh();
  });
  // Somebody who pastes all three parts of a login at once, or a line of a .env file, means the fields.
  const paste = async (event) => {
    const text = event.clipboardData?.getData('text') ?? '';
    if (!/[\s=]/.test(text.trim()) || event.target.tagName === 'TEXTAREA') return;
    event.preventDefault();
    const field = event.target.name;
    const { found } = await post('/accounts/recognize', { text }).catch(() => ({ found: [] }));
    const mine = found.filter((f) => f.provider === p.id);
    if (mine.length !== 1) return form.set(field, text.trim());
    const cut = cutOut(text, mine[0]);
    setType(cut.type);
    return form.setAll((old) => ({ ...old, ...cut.values, ...Object.fromEntries(Object.entries(cut.options).map(([k, x]) => [`option_${k}`, x])) }));
  };
  if (done) return html`<${Done} result=${done} name=${p.name} again=${() => setDone(null)} replaced=${target} />`;
  if (wait) return html`<p class="waiting">Loading…</p>`;
  const question = error?.ask && error.code !== 'choose_store' ? error : null;
  const placed = error && { message: error.message, field: p.options.some((o) => o.name === error.field) ? `option_${error.field}` : error.field };
  const lead = p.options.filter((o) => o.required);
  const more = p.options.filter((o) => !o.required);
  const another = !target && accounts.some((a) => a.provider === p.id && ['active', 'paused', 'file'].includes(a.status));
  const name = !target && html`<${Text} form=${form} name="name" label="Name" optional maxlength="80" placeholder=${usualName(p, accounts)} help=${another ? `You have an account of ${p.name} already. A name tells them apart.` : null} />`;
  return html`<div class="board connect"><div class="board-main">
      <p class="lede soft">${tells(p)}. ${BILLING[p.billing]}.</p>
      ${p.ways.length > 1 && html`<${Segments} label="Which kind of key" value=${way.type} options=${p.ways.map((w) => [w.type, w.type])} onChange=${(t) => { setType(t); clear(); }} />`}
      <section class="step"><h2><i>1</i>Make a key for CostWire</h2><ol class="ways">${way.steps.map((s) => html`<li key=${s}><${Step} text=${s} /></li>`)}</ol>
        <a class="button edge" href=${way.create} target="_blank" rel="noreferrer">Open ${p.name}<${Icon} name="out" size=${13} /></a></section>
      <section class="step"><h2><i>2</i>Know what it can do</h2><p><${Power} level=${way.power} size=${15} />. ${way.warning}</p>${p.charges && html`<${Notice} icon="receipt">${p.charges}</${Notice}>`}</section>
      <section class="step"><h2><i>3</i>Paste it here</h2>
        ${demo ? html`<${Notice}>The demo never talks to a provider, so nothing can be connected in it.</${Notice}>` : !can ? html`<${Notice}>This is a read-only copy, so nothing can be connected here.</${Notice}>` : html`<form noValidate onPaste=${paste} onSubmit=${(e) => { e.preventDefault(); if (!busy) send(); }}><${Errors} error=${question ? null : placed}>
          ${way.fields.map((f) => html`<${Field} key=${f.name} label=${f.label} name=${f.name} help=${f.help}>${(props) => (f.secret ? html`<${Secret} area=${f.multiline} ...${props} ...${form.of(f.name)} placeholder=${f.placeholder} />`
            : html`<input class="input key" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck=${false} ...${props} ...${form.of(f.name)} placeholder=${f.placeholder} />`)}</${Field}>`)}
          ${lead.map((o) => html`<${Option} key=${o.name} form=${form} o=${o} />`)}
          ${another && name}
          ${(error?.code === 'choose_store' || (!catalog.default && stores.length > 0)) && html`<${Stores} form=${form} stores=${stores} />`}
          <details class="fold" open=${more.some((o) => placed?.field === `option_${o.name}`)}><summary>More settings</summary><div class="form">
            ${more.map((o) => html`<${Option} key=${o.name} form=${form} o=${o} />`)}
            ${!target && html`<div class="pair">${!another && name}<${Pick} form=${form} name="environment" label="Used for" optional options=${[['', 'Not set'], ...choices.environments.map((e) => [e.id, e.name])]} /></div>`}
            ${catalog.default && stores.length > 1 && html`<${Stores} form=${form} stores=${stores} usual=${catalog.default} />`}</div></details>
          ${placed && !question && !placed.field && error.code !== 'choose_store' && html`<p class="wrong" role="alert"><${Icon} name="critical" size=${14} />${error.message}</p>`}
          ${question ? html`<${Question} error=${question} busy=${busy} onAnswer=${send} onCancel=${clear} />` : html`<div class="form-foot"><button class="button main" disabled=${busy}>${busy ? `Asking ${p.name}…` : target ? 'Use this key' : `Connect ${p.name}`}</button><span class="quiet">It is tried once before it is kept.</span></div>`}
        </${Errors}></form>`}
      </section>
    </div>
    <aside class="board-rail" aria-label="About this key">
      <section class="block"><h2>What CostWire reads</h2><ul class="bullets">${way.reads.map((t) => html`<li key=${t}>${t}</li>`)}</ul></section>
      <section class="block"><h2>What the key has to be allowed</h2><ul class="needs">${way.needs.map((n) => html`<li key=${n.permission}><strong>${n.permission}</strong>${n.optional && html` <span class="quiet">optional</span>`}<small>${n.why}</small></li>`)}</ul></section>
      ${store && html`<section class="block"><h2>Where it is kept</h2><p>${store.name}, on this computer.</p><p class="soft">${store.note} CostWire sends it to ${p.name} and to nobody else.</p></section>`}
      <section class="block"><h2>To take it back</h2><p class="soft">Disconnecting makes CostWire forget it. To end the key itself, <a href=${way.revoke} target="_blank" rel="noreferrer">revoke it at ${p.name}<${Icon} name="out" size=${12} class="inline" /></a>.</p></section>
      ${p.limits.length > 0 && html`<section class="block"><h2>What it cannot tell</h2><ul class="bullets">${p.limits.map((t) => html`<li key=${t}>${t}</li>`)}</ul></section>`}
      <section class="block"><h2 class="row">How far this is tested<${Hint} label="The pages it is built from"><h3>Read on ${longDay(p.checkedOn)}</h3><ul class="bullets">${p.docs.map((d) => html`<li key=${d}><a href=${d} target="_blank" rel="noreferrer">${d.replace(/^https?:\/\/(www\.)?/, '')}</a></li>`)}</ul></${Hint}></h2>
        <p class="soft">${p.verified === 'live' ? 'Tried with a live account.' : `Built from ${p.name}'s official documentation and tested against made-up answers. Nobody has tried it with a live account yet, so compare the first numbers with ${p.name}'s own page.`}</p></section>
    </aside></div>`;
}

/** One thing to do at the provider. What has to be pasted there can be copied. */
function Step({ text }) {
  const at = text.search(/\{".*\}$/);
  if (at < 0) return text;
  const code = text.slice(at);
  return html`${text.slice(0, at).trim()}:<span class="to-copy"><code>${code}</code><${Copy} text=${code} label="Copy this" /></span>`;
}

const Stores = ({ form, stores, usual }) => html`<fieldset class="field stores"><legend class="label">Where to keep the key</legend>${stores.map((s) => html`<label key=${s.id} class="check"><input type="radio" name="store" value=${s.id} checked=${(form.values.store || usual) === s.id} onChange=${() => form.set('store', s.id)} /><span>${s.name}${!s.encrypted && html` <span class="warn">not encrypted</span>`}<span class="help">${s.note}</span></span></label>`)}</fieldset>`;

/** Something only the owner of the account can know. */
function Question({ error, busy, onAnswer, onCancel }) {
  const { today } = useApp();
  const { kind, name, balance } = error.ask;
  const last = balance?.[0];
  const answers = { replace_key: [['replace', `Use it for ${name}`]], new_account: [['different', 'Add it as its own account']], same_account: [['same', `Yes, it is ${name}`], ['different', 'No, another one']], from_files: [['same', 'Yes, make them one'], ['different', 'No, keep them apart']] }[kind] ?? [];
  return html`<div role="alert"><${Notice} level="warning" icon="help"><strong>${error.message}</strong>${kind === 'same_account' && last && html`<span>${name} had ${money(last.amount, last.unit)} left on ${nearDay(last.at.slice(0, 10), today)}. If ${error.ask.name} is the same account, its history goes on. If not, this one starts its own.</span>`}
    <div class="form-foot">${answers.map(([id, text], i) => html`<button key=${id} type="button" class=${cx('button', i === 0 ? 'main' : 'edge')} disabled=${busy} onClick=${() => onAnswer(id)}>${text}</button>`)}<button type="button" class="button plain" disabled=${busy} onClick=${onCancel}>Cancel</button></div></${Notice}></div>`;
}

/** It worked. The first reading takes a moment, so this says how it is going. */
function Done({ result, name, again, replaced }) {
  const { state } = useApp();
  const { data: a } = useData(`/accounts/${result.account}`);
  const reading = useReading(result.account);
  const month = mainUnit(a?.month);
  const first = !state.setup.project;
  return html`<div class="done-box"><h2><${Icon} name="done" size=${18} class="good" />${replaced ? `${a?.name ?? name} uses the new key` : `${a?.name ?? name} is connected`}</h2>
    <p aria-live="polite">${reading ? 'CostWire reads its history now. That can take a minute, and you do not have to wait for it.'
      : a?.state === 'error' ? html`<span class="bad">The first reading did not work: ${a.error}</span>`
        : a?.lastGoodAt ? html`It was read just now.${month ? html` This month so far: <strong class="num">${money(month.total.net, month.unit)}</strong>.` : ''}${a.balances[0] ? html` Left on it: <strong class="num">${money(a.balances[0].amount, a.balances[0].unit)}</strong>.` : ''}` : 'It is read in a moment.'}</p>
    ${result.warnings.length > 0 && html`<${Notice} level="warning"><ul class="stack">${result.warnings.map((w) => html`<li key=${w}>${w}</li>`)}</ul></${Notice}>`}
    ${result.kept && html`<${Notices} kind="loose_keys" />`}
    <div class="form-foot"><a class="button main" href=${href(`/accounts/${result.account}`)}>Open it</a>${first && html`<a class="button edge" href=${href('/projects/assign')}>Say what it is for</a>`}<button type="button" class="button plain" onClick=${() => { again(); go('/accounts/connect'); }}>Connect another</button></div></div>`;
}
