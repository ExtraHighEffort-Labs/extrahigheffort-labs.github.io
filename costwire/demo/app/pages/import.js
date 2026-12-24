// Reading a file: what a service CostWire cannot ask has charged, or the months before an account
// was connected. The file is read here first, and what it comes to is shown next to its first
// lines, so it can be held against the invoice before anything counts. Only what the file leaves
// open is asked.
import { decodeText } from '/costwire/demo/program/engine/text.mjs';
import { post, refresh } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { bytes, count, isMoney, longDay, money, monthEnd, monthName, monthStart, nearDay, range } from '../lib/format.js';
import { useAction, useData, useSettled } from '../lib/hooks.js';
import { cx, html, useEffect, useId, useMemo, useRef, useState } from '../lib/html.js';
import { href, useRoute } from '../lib/router.js';
import { FileList, totalOf } from '../ui/files.js';
import { COMMON, Errors, Field, OneOf, Select } from '../ui/form.js';
import { Icon, Mark } from '../ui/icon.js';
import { Notice, Tone } from '../ui/parts.js';
import { Head } from '../ui/shell.js';
import { Big } from '../ui/spend.js';

const TYPES = '.csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain';
const MOST = 15 * 1024 * 1024;
/** What is decided about a file. It starts over with every new one. */
const OPEN = { columns: {}, dayFirst: undefined, decimal: undefined, currency: undefined, purchases: undefined, from: '', to: '', mode: 'replace' };

/** What to say next to a question that is still open when the button is pressed. */
const MISSING = { day: 'Choose the column with the date.', amount: 'Choose the column with the amount.', dayFirst: 'Choose one.', decimal: 'Choose one.', currency: 'Choose the currency.', service: 'Give the service a name.' };

const bodyOf = (file, { account, service, from, to, ...rest }) => ({
  ...rest, text: file.text, file: file.name, from: from || undefined, to: to || undefined, ...(account ? { account } : service === null ? {} : { service }),
});

export function Import() {
  const { query } = useRoute();
  const { can } = useApp();
  const uid = query.account ?? null;
  const target = useData(uid ? `/accounts/${uid}` : null);
  return html`<${Head} title="Read a file" back=${uid ? [target.data?.name ?? 'Account', `/accounts/${uid}`] : ['Accounts', '/accounts']} />
    <div class="page">${can ? html`<${Reader} key=${uid} uid=${uid} />` : html`<${Notice}>This is a read-only copy, so nothing can be added to it.</${Notice}>`}</div>`;
}

/**
 * Files that are dropped or pasted anywhere on the page. Without this, missing the box by a
 * little would make the browser leave the page and open the file.
 */
function useDrop(take) {
  const [over, setOver] = useState(false);
  const now = useRef(take);
  now.current = take;
  useEffect(() => {
    let inside = 0;
    const holds = (event) => event.dataTransfer?.types.includes('Files');
    const set = (n) => { inside = Math.max(0, n); setOver(inside > 0); };
    const on = {
      dragenter: (event) => { if (holds(event)) set(inside + 1); },
      dragleave: (event) => { if (holds(event)) set(inside - 1); },
      dragover: (event) => { if (holds(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } },
      drop: (event) => { if (!holds(event)) return; event.preventDefault(); set(0); if (event.dataTransfer.files[0]) now.current(event.dataTransfer.files[0]); },
      paste: (event) => {
        if (event.target.closest?.('input, textarea')) return;
        const text = event.clipboardData?.getData('text') ?? '';
        const file = event.clipboardData?.files[0] ?? (/\n/.test(text.trim()) ? new File([text], 'Pasted rows') : null);
        if (file) { event.preventDefault(); now.current(file); }
      },
    };
    for (const [type, listener] of Object.entries(on)) document.addEventListener(type, listener);
    return () => { for (const [type, listener] of Object.entries(on)) document.removeEventListener(type, listener); };
  }, []);
  return over;
}

/** What the server makes of the file, asked again after every change. `old` until the answer is about what is on screen. */
function usePlan(file, form) {
  const input = useMemo(() => file && { file, body: bodyOf(file, form) }, [file, form]);
  const [answer, set] = useState({ file: null, input: null, plan: null, error: null });
  const settled = useSettled(input, answer.file === file ? 180 : 0);
  useEffect(() => {
    if (!settled) return undefined;
    let on = true;
    const keep = (next) => { if (on) set((last) => ({ plan: last.file === settled.file ? last.plan : null, error: null, ...next, file: settled.file, input: settled })); };
    post('/imports/preview', settled.body).then((plan) => keep({ plan }), (error) => keep({ error }));
    return () => { on = false; };
  }, [settled]);
  return answer.file === file ? { plan: answer.plan, error: answer.error, old: answer.input !== input } : { plan: null, error: null, old: true };
}

function Reader({ uid }) {
  const { today } = useApp();
  const [file, setFile] = useState(null);
  const [form, setForm] = useState({ ...OPEN, account: uid, service: null, apart: undefined });
  const [wrong, setWrong] = useState(null);
  const [done, setDone] = useState(null);
  const [tried, setTried] = useState(false);
  const { plan, error, old } = usePlan(file, form);
  const [add, { busy, error: refused }, clear] = useAction(async () => {
    setTried(true);
    if (plan.ask.length || (plan.twins.length && !form.apart)) return;
    const result = await post('/imports', bodyOf(file, form));
    await refresh();
    setDone({ ...result, totals: plan.totals, left: plan.rejectedCount });
  });
  const put = (change) => { clear(); setForm((now) => ({ ...now, ...change })); };
  const take = async (chosen) => {
    clear();
    setDone(null);
    setTried(false);
    if (chosen.size > MOST) return setWrong(`This file is ${bytes(chosen.size)}. This page takes up to 15 MB. In a terminal, “costwire import” takes larger ones.`);
    const text = decodeText(new Uint8Array(await chosen.arrayBuffer()));
    setWrong(null);
    setFile({ name: chosen.name, size: chosen.size, text });
    return setForm((now) => ({ ...now, ...OPEN }));
  };
  const over = useDrop(take);
  // Pressed too early: every open question says so, not only the first.
  const missing = useMemo(() => (tried && plan?.ask.length ? { fields: Object.fromEntries(plan.ask.map((name) => [name, MISSING[name]])) } : null), [tried, plan]);
  if (done) return html`<${Done} result=${done} again=${() => { setDone(null); setFile(null); setTried(false); setForm({ ...OPEN, account: uid, service: null, apart: undefined }); }} />`;
  const about = wrong ?? (error?.field === 'text' || (error && !plan) ? error.message : null);
  const placed = error && plan ? error : refused && refused.field !== 'text' ? refused : missing;
  return html`<div class="board connect"><div class="board-main">
      <section class="step"><h2><i>1</i>Choose the file</h2>
        ${file ? html`<div class=${cx('file-bar', over && 'over')}><${Icon} name="file" size=${18} /><span class="cut"><strong>${file.name}</strong> <span class="quiet">${plan ? `${count(plan.lines, 'line')}, ` : ''}${bytes(file.size)}</span></span><${Choose} take=${take} class="text-button push">Another file</${Choose}></div>`
          : html`<div class=${cx('drop', over && 'over')}><${Choose} take=${take} class="button main"><${Icon} name="upload" size=${14} />Choose a file</${Choose}><p class="soft">Or drop it here. You can also paste rows from a spreadsheet.</p></div>`}
        <div aria-live="polite">${about && html`<p class="wrong"><${Icon} name="critical" size=${14} />${about}</p>`}${file && !plan && !about && html`<p class="soft">Reading…</p>`}</div>
      </section>
      ${plan && html`<${Errors} error=${placed}>
        <section class="step"><h2><i>2</i>Say which service it is from</h2><div class="form"><${Service} plan=${plan} form=${form} put=${put} fixed=${uid} tried=${tried} /></div></section>
        <section class="step"><h2><i>3</i>Compare it with your invoice</h2><${Result} plan=${plan} form=${form} put=${put} old=${old} />
          ${refused && (!refused.field || refused.field === 'text') && html`<p class="wrong" role="alert"><${Icon} name="critical" size=${14} />${refused.message}</p>`}
          ${plan.already?.same ? html`<div class="form-foot"><a class="button main" href=${href(`/accounts/${plan.account.key}`)}>Open ${plan.account.name}</a><span class="quiet">This file is counted already, since ${nearDay(plan.already.at.slice(0, 10), today)}.</span></div>`
            : html`<div class="form-foot"><button type="button" class="button main" disabled=${busy || old || Boolean(plan.problem)} onClick=${add}>${busy ? 'Adding…' : plan.totals.length && !plan.ask.length ? `Add ${plan.totals.length === 1 ? totalOf(plan.totals) : count(plan.count, 'line')} to ${plan.account?.name ?? plan.service}` : 'Add these charges'}</button><span class="quiet">You can take the file out again at any time.</span></div>`}
        </section></${Errors}>`}
    </div>
    <${Aside} uid=${uid} /></div>`;
}

/** A button that opens the file window of the computer. */
const Choose = ({ take, class: extra, children }) => html`<label class=${cx('choose', extra)}><input type="file" class="hear" accept=${TYPES} onChange=${(event) => { const [file] = event.target.files; event.target.value = ''; if (file) take(file); }} />${children}</label>`;

const Aside = ({ uid }) => {
  const files = useData('/imports', { account: uid });
  return html`<aside class="board-rail" aria-label="About reading files">
    <section class="block"><h2>What it has to look like</h2><p class="soft">CSV, with one charge in every line: a day and an amount, and anything else next to it. Billing pages call it an export. A spreadsheet can be saved as CSV.</p></section>
    <section class="block"><h2>What happens with it</h2><ul class="bullets"><li>It is read on this computer and sent nowhere.</li><li>CostWire keeps the lines and not the file, so every amount can be traced back to its line.</li><li>Where a provider has answered for a day itself, its answer counts. A file only fills the other days.</li></ul></section>
    ${files.data?.length > 0 && html`<section class="block"><h2>${uid ? 'Files of this account' : 'Files that were read'}</h2><${FileList} list=${files.data.slice(0, 6)} />${files.data.length > 6 && html`<p class="more"><a href=${href('/settings/data')}>All ${files.data.length}</a></p>`}</section>`}
  </aside>`;
};

// ---------- Whose it is ----------

function Service({ plan, form, put, fixed, tried }) {
  const id = useId();
  const accounts = useData('/accounts');
  const catalog = useData('/providers');
  const names = useMemo(() => {
    const list = accounts.data ?? [];
    return [...new Set([...list.filter((a) => a.status === 'file'), ...list.filter((a) => a.status !== 'file')].map((a) => a.name).concat((catalog.data?.providers ?? []).map((p) => p.name)))];
  }, [accounts.data, catalog.data]);
  if (form.account && plan.account) {
    return html`<div class="row"><${Mark} provider=${plan.account.provider} /><strong class="cut">${plan.account.name}</strong>${!fixed && html`<button type="button" class="text-quiet" onClick=${() => put({ account: null })}>Another one</button>`}</div>`;
  }
  const like = form.service === null && plan.account;
  const help = plan.twins.length ? null : like ? 'The last file with these columns was from here.'
    : plan.canConnect ? html`CostWire can also read ${plan.service} by itself. <a href=${href(`/accounts/connect/${plan.provider}`)}>Connect it</a>`
      : plan.account ? 'It goes to the files that are here already.' : 'A new name becomes an account of its own.';
  return html`<${Field} label="Service" name="service" help=${help}>${(p) => html`<input class="input" type="text" list=${`${id}-names`} autocomplete="off" maxlength="80" placeholder="Hetzner, for example" ...${p} value=${form.service ?? plan.account?.name ?? ''} onInput=${(e) => put({ service: e.target.value, apart: undefined })} />`}</${Field}>
    <datalist id=${`${id}-names`}>${names.map((name) => html`<option key=${name} value=${name} />`)}</datalist>
    ${plan.twins.length > 0 && html`<fieldset class="field stores"><legend class="label">${plan.twins.length === 1 ? `${plan.twins[0].name} is here already. Is this file about the same account?` : 'Is this file about an account that is here already?'}</legend>
      ${plan.twins.map((t) => html`<label key=${t.key} class="check"><input type="radio" name=${`${id}-twin`} checked=${false} onChange=${() => put({ account: t.key })} /><span>${plan.twins.length === 1 ? 'Yes, the same one' : t.name}<span class="help">The file fills the days that could not be read. No day is counted twice.</span></span></label>`)}
      <label class="check"><input type="radio" name=${`${id}-twin`} checked=${form.apart === true} onChange=${() => put({ apart: true })} /><span>No, another one<span class="help">It becomes an account of its own.</span></span></label>
      ${tried && !form.apart && html`<p class="wrong" role="alert"><${Icon} name="critical" size=${14} />Choose one.</p>`}</fieldset>`}`;
}

// ---------- What it comes to ----------

/** 'November', 'July to September', 'December so far' */
const wholeName = ({ from, to }) => `${monthName(from, { year: false })}${to > monthEnd(from) ? ` to ${monthName(to, { year: false })}` : ''}${to < monthEnd(to) ? ' so far' : ''}`;

function Result({ plan, form, put, old }) {
  const { today } = useApp();
  const [first, ...others] = plan.totals;
  const [shown, setShown] = useState(false);
  const lost = plan.use.day === null || plan.use.amount === null;
  // Nothing that could be read is a question of columns. Days that are known already are not.
  const known = plan.count === 0 && plan.left.stated > 0;
  useEffect(() => { if (lost || (plan.problem && !known)) setShown(true); }, [lost, plan.problem, known]);
  const wide = form.from && plan.from === monthStart(plan.first) && plan.from !== plan.first;
  return html`<${Questions} plan=${plan} form=${form} put=${put} />
    ${plan.problem && html`<${Notice} level=${known ? 'info' : 'critical'}>${plan.problem}</${Notice}>`}
    ${first && html`<div class=${cx('import-sum', old && 'old')} aria-live="polite">
      ${first.unit ? html`<${Big} value=${first.amount} unit=${first.unit} />` : html`<p class="big">${money(first.amount, 'USD').replace('$', '')}</p>`}
      <p class="now-words">${others.length > 0 && html`and ${totalOf(others)}, `}${range(plan.from, plan.to, { today })}, in ${count(plan.count, 'line')}.
        ${plan.whole && !form.from ? html` Is this all of ${wholeName(plan.whole)}? <button type="button" class="text-quiet" aria-label=${`Yes, it is all of ${wholeName(plan.whole)}`} onClick=${() => put(plan.whole)}>Yes</button>` : wide ? html` <button type="button" class="text-quiet" onClick=${() => put({ from: '', to: '' })}>Only ${range(plan.first, plan.last, { today })}</button>` : ''}</p></div>`}
    ${plan.sample.length > 0 && html`<div class=${cx('table-box', old && 'old')}><table class="table dense"><thead><tr><th scope="col">Day</th><th scope="col" class="name">What for</th>${plan.use.source !== null && html`<th scope="col" class="hide-3">${plan.columns[plan.use.source].name}</th>`}<th scope="col" class="n">Amount</th></tr></thead>
      <tbody>${plan.sample.map((l) => html`<tr key=${l.line}><td class="nowrap soft">${nearDay(l.day, today)}</td><td class="name"><span class="cut">${l.item}</span></td>${plan.use.source !== null && html`<td class="hide-3 soft"><span class="cut from">${l.source}</span></td>`}<td class="n">${l.unit ? money(l.amount, l.unit) : money(l.amount, 'USD').replace('$', '')}</td></tr>`)}</tbody></table>
      ${plan.count > plan.sample.length && html`<p class="more quiet">and ${count(plan.count - plan.sample.length, 'more line')}</p>`}</div>`}
    <${Notes} plan=${plan} form=${form} put=${put} />
    <details class="fold" open=${shown} onToggle=${(e) => setShown(e.currentTarget.open)}><summary>How it was read</summary><${Columns} plan=${plan} form=${form} put=${put} /></details>`;
}

/** What the file leaves open. An example is easier to answer than a rule. */
function Questions({ plan, form, put }) {
  const { settings: s } = plan;
  const as = (text) => money(text, 'USD').replace('$', '');
  const said = saidBy(plan);
  // A $ can be another dollar. A code in the name of a column cannot be anything else.
  const asks = plan.use.amount !== null && plan.use.currency === null && s.currencyFrom !== 'name' && (s.currencyFrom !== 'amounts' || said === 'USD');
  if (!plan.dates && !plan.amounts && !asks) return null;
  return html`<div class="form import-asks">
    ${plan.dates && html`<${OneOf} name="dayFirst" label=${`What does ${plan.dates.text} mean?`} value=${s.dayFirst === null ? null : s.dayFirst ? 'day' : 'month'} options=${[['month', longDay(plan.dates.monthFirst)], ['day', longDay(plan.dates.dayFirst)]]} onChange=${(v) => put({ dayFirst: v === 'day' })} />`}
    ${plan.amounts && html`<${OneOf} name="decimal" label=${`How much is ${plan.amounts.text}?`} value=${s.decimal} options=${[['.', as(plan.amounts.point)], [',', as(plan.amounts.comma)]]} onChange=${(v) => put({ decimal: v })} />`}
    ${asks && html`<${Field} label="Which currency is it in?" name="currency" help=${said === 'USD' ? 'A $ was taken for US dollars.' : null}>${(p) => html`<${Select} ...${p} value=${form.currency ?? (s.currencyFrom === 'before' ? s.currency : '')} options=${[['', said ? `${said}, as the file says` : 'Choose…'], ...COMMON.map((c) => [c, c])]} onChange=${(v) => put({ currency: v || undefined })} />`}</${Field}>`}
  </div>`;
}

/** The currency the file itself says, in its amounts or in the name of their column. */
const saidBy = (plan) => (['amounts', 'name'].includes(plan.settings.currencyFrom) ? plan.read[0]?.unit ?? null : null);

const ROLES = [['day', 'Date'], ['amount', 'Amount'], ['item', 'What for'], ['source', 'Split by']];

/** Which column says what, with what is in it. */
function Columns({ plan, form, put }) {
  const { today } = useApp();
  const pick = (role, value) => put({ columns: { ...form.columns, [role]: value === '' ? null : Number(value) } });
  const said = saidBy(plan);
  const currency = plan.use.currency !== null ? String(plan.use.currency) : form.currency ?? (plan.settings.currencyFrom === 'before' ? plan.settings.currency : '');
  const pay = (value) => (/^\d+$/.test(value) ? pick('currency', value) : put({ columns: { ...form.columns, currency: null }, currency: value || undefined }));
  return html`<div class="columns">${ROLES.map(([role, name]) => {
      const at = plan.use[role];
      const needed = role === 'day' || role === 'amount';
      return html`<${Field} key=${role} class="across" name=${role} label=${name} help=${at === null ? null : plan.columns[at].sample.join(', ')}>${(p) => html`<${Select} ...${p} value=${at === null ? '' : String(at)} options=${[...(needed ? (at === null ? [['', 'Choose…']] : []) : [['', 'Not in the file']]), ...plan.columns.map((c) => [String(c.index), c.name])]} onChange=${(v) => pick(role, v)} />`}</${Field}>`;
    })}
    <${Field} class="across" name="money" label="Currency">${(p) => html`<${Select} ...${p} value=${currency} onChange=${pay} options=${[['', said ? `${said}, as the file says` : 'Not in the file'], { group: 'In a column', options: plan.columns.map((c) => [String(c.index), c.name]) }, { group: 'All of it in', options: COMMON.map((c) => [c, c]) }]} />`}</${Field}>
    ${plan.first && html`<${Field} class="across" name="from" label="First day" help="Days in between without a line cost nothing.">${(p) => html`<input class="input" type="date" max=${today} ...${p} value=${form.from || plan.from} onChange=${(e) => put({ from: e.target.value })} />`}</${Field}>
      <${Field} class="across" name="to" label="Last day" help="Days outside stay unknown.">${(p) => html`<input class="input" type="date" max=${today} ...${p} value=${form.to || plan.to} onChange=${(e) => put({ to: e.target.value })} />`}</${Field}>`}</div>`;
}

/** Lines that do not count, files about the same days: whatever makes the total something else than the sum of the file. */
function Notes({ plan, form, put }) {
  const { today } = useApp();
  const { left, memo } = plan;
  const notes = [];
  const act = (text, change) => html` <button type="button" class="text-quiet" onClick=${() => put(change)}>${text}</button>`;
  if (plan.already && !plan.already.same) notes.push(['info', html`This file was read before, on ${nearDay(plan.already.at.slice(0, 10), today)}. Read like this, it takes the place of the first time.`]);
  if (left.stated && plan.count) notes.push(['info', html`${count(left.stated, 'line is', 'lines are')} on days ${plan.account?.name ?? 'the provider'} has answered for itself. ${left.stated === 1 ? 'It does' : 'They do'} not count, so nothing counts twice.`]);
  if (plan.earlier.length) {
    const names = plan.earlier.slice(0, 2).map((f) => f.file || 'an earlier file').join(' and ') + (plan.earlier.length > 2 ? ` and ${plan.earlier.length - 2} more` : '');
    notes.push(['info', form.mode === 'add' ? html`${names} ${plan.earlier.length === 1 ? 'is' : 'are'} about the same days. Both count.${act('Take its place', { mode: 'replace' })}` : html`This takes the place of ${names} for these days.${act('Count both', { mode: 'add' })}`]);
  }
  if (memo.buying && plan.settings.purchases === 'leave') notes.push(['info', html`${count(memo.buying, 'line is', 'lines are')} about credit that was bought. What it was used for is in the file too, so only that counts.${act('Count the purchases', { purchases: 'count' })}`]);
  if (memo.buying && plan.settings.purchases === 'count') notes.push(['info', html`${count(memo.buying, 'line is', 'lines are')} about credit that was bought, and ${memo.buying === 1 ? 'counts' : 'count'} as money spent.${act('Leave them out', { purchases: 'leave' })}`]);
  if (memo.lines > (plan.settings.purchases === 'leave' ? memo.buying : 0)) notes.push(['info', 'Payments of a bill are not counted. The charges they paid for are.']);
  if (left.outside) notes.push(['info', `${count(left.outside, 'line is', 'lines are')} on other days and ${left.outside === 1 ? 'does' : 'do'} not count.`]);
  if (left.zero) notes.push(['info', `${count(left.zero, 'line is', 'lines are')} about nothing: the amount is zero.`]);
  if (!notes.length && !plan.rejectedCount) return null;
  return html`<ul class="report-notes">${notes.map(([level, text], i) => html`<li key=${i}><${Tone} level=${level} size=${14} /><span>${text}</span></li>`)}
    ${plan.rejectedCount > 0 && html`<li><${Tone} level="warning" size=${14} /><details class="fold"><summary>${count(plan.rejectedCount, 'line')} could not be read and will not count</summary><ul class="bullets">${plan.rejected.slice(0, 20).map((r) => html`<li key=${r.line}>Line ${r.line}: ${r.why}</li>`)}</ul>${plan.rejectedCount > 20 && html`<p class="quiet">and ${plan.rejectedCount - 20} more</p>`}</details></li>`}</ul>`;
}

/** It counts now. The next thing to know is what it was for. */
function Done({ result, again }) {
  const { today } = useApp();
  const { data: a } = useData(`/accounts/${result.account}`);
  return html`<div class="done-box"><h2><${Icon} name="done" size=${18} class="good" />${totalOf(result.totals)} ${result.totals.length === 1 && isMoney(result.totals[0].unit) ? 'was' : 'were'} added to ${a?.name ?? '…'}</h2>
    <p>${count(result.lines, 'line')}, ${range(result.from, result.to, { today })}.${result.left > 0 ? ` ${count(result.left, 'line')} could not be read and ${result.left === 1 ? 'does' : 'do'} not count.` : ''}</p>
    <div class="form-foot"><a class="button main" href=${href(`/accounts/${result.account}`)}>Open it</a><a class="button edge" href=${href('/projects/assign', { account: result.account })}>Say what it is for</a><button type="button" class="button plain" onClick=${again}>Read another file</button></div></div>`;
}
