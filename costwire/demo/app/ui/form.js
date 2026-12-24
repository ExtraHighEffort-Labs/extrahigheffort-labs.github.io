// Forms: a label above every field, help under it, and what is wrong in words next to the field
// it is about. The server decides what is wrong; the page only shows it in the right place.
import { useApp } from '../lib/app.js';
import { refresh } from '../lib/api.js';
import { useAction, useData } from '../lib/hooks.js';
import { createContext, cx, html, useContext, useEffect, useId, useRef, useState } from '../lib/html.js';
import { Badge, Icon } from './icon.js';
import { Dialog, say } from './overlay.js';

const Wrong = createContext(null);
/** What is wrong with a field: one the server named, or several the page found by itself in `fields`. */
const useWrong = (name) => {
  const error = useContext(Wrong);
  return error?.fields?.[name] ?? (error?.field === name ? error.message : null);
};

/** The values of a form: { values, set, props(name), changed }. */
export function useForm(initial) {
  const [values, setValues] = useState(initial);
  const first = useRef(JSON.stringify(initial));
  const set = (name, value) => setValues((now) => ({ ...now, [name]: value }));
  return {
    values, set, setAll: setValues,
    /** What an input needs to show and change one value. */
    of: (name) => ({ name, value: values[name] ?? '', onInput: (e) => set(name, e.target.value) }),
    changed: JSON.stringify(values) !== first.current,
    settle: () => { first.current = JSON.stringify(values); },
  };
}

/**
 * One field: label, input, help, error.
 * @param {{ label: any, name: string, help?: any, optional?: boolean, children: (props: object) => any }} props
 */
export function Field({ label, name, help, optional, children, class: extra }) {
  const id = useId();
  const wrong = useWrong(name);
  const about = [help && `${id}-help`, wrong && `${id}-wrong`].filter(Boolean).join(' ') || undefined;
  return html`<div class=${cx('field', extra)}>
    <label for=${id}>${label}${optional && html` <span class="optional">optional</span>`}</label>
    ${children({ id, name, 'aria-describedby': about, 'aria-invalid': wrong ? 'true' : undefined })}
    ${wrong && html`<p id=${`${id}-wrong`} class="wrong"><${Icon} name="critical" size=${14} />${wrong}</p>`}
    ${help && html`<p id=${`${id}-help`} class="help">${help}</p>`}
  </div>`;
}

export const Text = ({ form, name, label, help, optional, area, ...rest }) => html`<${Field} label=${label} name=${name} help=${help} optional=${optional}>${(p) => (area ? html`<textarea class="input" ...${p} ...${form.of(name)} ...${rest}></textarea>` : html`<input class="input" type="text" autocomplete="off" ...${p} ...${form.of(name)} ...${rest} />`)}</${Field}>`;

export const Day = ({ form, name, label, help, optional, ...rest }) => html`<${Field} label=${label} name=${name} help=${help} optional=${optional}>${(p) => html`<input class="input" type="date" ...${p} ...${form.of(name)} ...${rest} />`}</${Field}>`;

/** A choice from a list. Options are [value, text] or { id, name }, and { group, options } for a part of them. */
export const Pick = ({ form, name, label, help, optional, options, onChange, ...rest }) => html`<${Field} label=${label} name=${name} help=${help} optional=${optional}>${(p) => html`<${Select} ...${p} ...${rest} value=${form.values[name] ?? ''} options=${options} onChange=${(v) => { form.set(name, v); onChange?.(v); }} />`}</${Field}>`;

export function Select({ options, value, onChange, class: extra, ...rest }) {
  const one = (o) => {
    if (o.group) return html`<optgroup key=${o.group} label=${o.group}>${o.options.map(one)}</optgroup>`;
    const [id, name] = Array.isArray(o) ? o : [o.id, o.name];
    return html`<option key=${id} value=${id} selected=${id === value}>${name}</option>`;
  };
  return html`<span class="select"><select class=${cx('input', extra)} ...${rest} value=${value} onChange=${(e) => onChange(e.target.value)}>${options.map(one)}</select><${Icon} name="down" size=${14} /></span>`;
}

export const Check = ({ form, name, label, help, disabled }) => html`<label class="check"><input type="checkbox" name=${name} checked=${Boolean(form.values[name])} disabled=${disabled} onChange=${(e) => form.set(name, e.target.checked)} /><span>${label}${help && html`${' '}<span class="help">${help}</span>`}</span></label>`;

export const COMMON = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'JPY', 'CNY', 'INR', 'KRW', 'SGD', 'BRL', 'MXN', 'TRY', 'ILS', 'AED', 'UZS', 'ZAR', 'NZD', 'HKD'];

/** A question with a few short answers, side by side. */
export function OneOf({ name, label, value, options, onChange }) {
  const id = useId();
  const wrong = useWrong(name);
  return html`<fieldset class="field one-of" aria-describedby=${wrong ? `${id}-wrong` : undefined}><legend class="label">${label}</legend>
    <span class="segments">${options.map(([key, text]) => html`<label key=${key}><input type="radio" name=${id} value=${key} checked=${value === key} aria-invalid=${wrong ? 'true' : undefined} onChange=${() => onChange(key)} /><span>${text}</span></label>`)}</span>
    ${wrong && html`<p id=${`${id}-wrong`} class="wrong"><${Icon} name="critical" size=${14} />${wrong}</p>`}</fieldset>`;
}

/** An amount with its currency next to it. */
export function Amount({ form, name = 'amount', unit = 'currency', label = 'Amount', help, optional, units = COMMON, autofocus }) {
  const now = form.values[unit];
  return html`<${Field} label=${label} name=${name} help=${help} optional=${optional}>${(p) => html`<span class="amount">
    <input class="input num" type="text" inputmode="decimal" autocomplete="off" autofocus=${autofocus} ...${p} ...${form.of(name)} />
    ${unit && html`<span class="select"><select class="input" name=${unit} aria-label="Currency" value=${now} onChange=${(e) => form.set(unit, e.target.value)}>${[...new Set([now, ...units])].filter(Boolean).map((c) => html`<option key=${c} value=${c} selected=${c === now}>${c}</option>`)}</select><${Icon} name="down" size=${14} /></span>`}</span>`}</${Field}>`;
}

const PERIODS = [['day', 'day'], ['week', 'week'], ['month', 'month'], ['quarter', 'quarter'], ['year', 'year']];

/** How often: every month, every 3 months, once. */
export function Cadence({ form, label = 'How often', once = 'Once', help }) {
  const { period, every } = form.values;
  const plenty = Number(every) > 1;
  const simple = [['month', 'Every month'], ['year', 'Every year'], ['quarter', 'Every quarter'], ['week', 'Every week'], ['day', 'Every day'], ...(once ? [['', once]] : []), ['own', 'Something else…']];
  const [own, setOwn] = useState(plenty);
  return html`<${Field} label=${label} name="period" help=${help}>${(p) => (own
    ? html`<span class="amount every"><span class="soft">Every</span><input class="input num" type="number" min="1" max="366" name="every" aria-label="Number" value=${every ?? 1} onInput=${(e) => form.set('every', e.target.value)} /><${Select} ...${p} value=${period || 'month'} options=${PERIODS.map(([id, name]) => [id, plenty ? `${name}s` : name])} onChange=${(v) => form.set('period', v)} /></span>`
    : html`<${Select} ...${p} value=${period ?? ''} options=${simple} onChange=${(v) => { if (v === 'own') { setOwn(true); form.setAll((now) => ({ ...now, every: 2, period: now.period || 'month' })); } else form.setAll((now) => ({ ...now, period: v, every: 1 })); }} />`)}</${Field}>`;
}

/** Color and picture of a project, in a grid that can be used with the keyboard. */
export function Look({ form }) {
  const { choices } = useApp();
  const id = useId();
  return html`<div class="look"><span class="look-now"><${Badge} class="big" project=${{ key: 'x', color: form.values.color, icon: form.values.icon || 'box' }} /></span>
    <fieldset class="swatches"><legend class="label">Color</legend>${choices.colors.map((c) => html`<label key=${c} style=${{ '--c': `var(--c-${c})` }} title=${c}><input type="radio" name=${`${id}c`} value=${c} aria-label=${c} checked=${form.values.color === c} onChange=${() => form.set('color', c)} /></label>`)}</fieldset>
    <fieldset class="pictures"><legend class="label">Picture</legend>${choices.icons.map((i) => html`<label key=${i} title=${i}><input type="radio" name=${`${id}i`} value=${i} aria-label=${i} checked=${form.values.icon === i} onChange=${() => form.set('icon', i)} /><${Icon} name=${i} /></label>`)}</fieldset></div>`;
}

/**
 * Who something is for: one project, several with a part each, or nobody.
 * The value is a list of { project, share }; an empty share is "whatever is left, divided equally".
 */
export function Shares({ form, name = 'shares', label = 'For which project', help, environments = false }) {
  const { data } = useData('/projects');
  const { choices } = useApp();
  const list = form.values[name];
  const projects = (data?.projects ?? []).filter((p) => p.status === 'active' || list.some((s) => s.project === p.key));
  const put = (i, change) => form.set(name, list.map((s, n) => (n === i ? { ...s, ...change } : s)));
  const free = projects.filter((p) => !list.some((s) => s.project === p.key));
  const given = list.reduce((sum, s) => sum + (Number(s.share) || 0), 0);
  const open = list.filter((s) => s.share === '' || s.share === undefined || s.share === null).length;
  const wrong = useContext(Wrong);
  const id = useId();
  return html`<fieldset class="field shares" aria-describedby=${wrong?.field === 'share' ? `${id}-wrong` : undefined}><legend class="label">${label}</legend>
    ${list.map((s, i) => html`<div key=${i} class="share-row">
      <${Select} aria-label=${`Project ${i + 1}`} value=${s.project ?? ''} options=${[['', 'No project'], ...projects.filter((p) => p.key === s.project || !list.some((o) => o.project === p.key)).map((p) => [p.key, p.name])]} onChange=${(v) => put(i, { project: v || null })} />
      ${environments && s.project && html`<${Select} aria-label=${`Environment ${i + 1}`} value=${s.environment ?? ''} options=${[['', 'Any environment'], ...choices.environments.map((e) => [e.id, e.name])]} onChange=${(v) => put(i, { environment: v || null })} />`}
      ${list.length > 1 && html`<span class="percent"><input class="input num" type="text" inputmode="decimal" aria-label=${`Part of project ${i + 1} in percent`} placeholder=${open && given < 100 ? String(Math.round(((100 - given) / open) * 100) / 100) : ''} value=${s.share ?? ''} onInput=${(e) => put(i, { share: e.target.value })} /><span>%</span></span>
        <button type="button" class="icon-button small" aria-label=${`Take out project ${i + 1}`} onClick=${() => form.set(name, list.filter((_, n) => n !== i).map((x, _, rest) => (rest.length === 1 ? { ...x, share: '' } : x)))}><${Icon} name="close" size=${14} /></button>`}</div>`)}
    ${wrong?.field === 'share' && html`<p id=${`${id}-wrong`} class="wrong"><${Icon} name="critical" size=${14} />${wrong.message}</p>`}
    ${free.length > 0 && list[0]?.project && html`<div><button type="button" class="text-quiet" onClick=${() => form.set(name, [...list, { project: free[0].key, share: '' }])}><${Icon} name="split" size=${13} />Share it with another project</button></div>`}
    ${help && html`<p class="help">${help}</p>`}
  </fieldset>`;
}
/** Shares as the server wants them: without the empty line that means "no project". */
export const sharesOut = (list) => list.filter((s) => s.project).map(({ project, share, environment }) => ({ project, ...(share === '' || share === undefined || share === null ? {} : { share }), ...(environment ? { environment } : {}) }));
export const sharesIn = (list) => (list?.length ? list.map((s) => ({ project: s.project, environment: s.environment ?? null, share: list.length > 1 ? String(s.share / 10_000) : '' })) : [{ project: null, share: '' }]);

/** What the server refused, until the field it is about says something else. */
export function useStanding(error, values) {
  const key = error?.field === 'share' ? 'shares' : error?.field;
  const now = JSON.stringify(values[key]);
  const then = useRef({ error: null });
  if (then.current.error !== error) then.current = { error, value: now };
  return key && then.current.value !== now ? null : error;
}

/** Something the server refused, for every field to look at. */
export function Errors({ error, children }) {
  const box = useRef(null);
  useEffect(() => {
    if (!error) return;
    const field = error.field && box.current?.querySelector(`[aria-invalid="true"], [name="${CSS.escape(error.field)}"]`);
    if (field) field.focus();
  }, [error]);
  return html`<${Wrong.Provider} value=${error}><div ref=${box} class="form">${children}</div></${Wrong.Provider}>`;
}

/**
 * A form in a window. It saves, brings every page up to date, says so and closes.
 *
 * @param {object} props
 * @param {string} props.title
 * @param {object} props.form          from useForm
 * @param {() => Promise<any>} props.save
 * @param {string} [props.done]        what to say when it worked
 * @param {any} [props.more]           buttons on the other side, such as Delete
 * @param {(result: any) => void} [props.onDone]
 */
export function FormDialog({ title, form, save, done, submit = 'Save', onClose, onDone, more, side, wide, children, lead, blocked }) {
  const id = useId();
  const [run, { busy, error: refused }] = useAction(async () => {
    const result = await save(form.values);
    form.settle();
    await refresh();
    if (done) say(typeof done === 'function' ? done(result) : done);
    onDone?.(result);
    onClose();
    return result;
  });
  const error = useStanding(refused, form.values);
  const placed = error?.field;
  return html`<${Dialog} title=${title} lead=${lead} side=${side} wide=${wide} onClose=${onClose} unsaved=${form.changed && !busy} footer=${html`
      <button type="submit" form=${id} class="button main" disabled=${busy || blocked}>${busy ? 'Saving…' : submit}</button><button type="button" class="button plain" onClick=${(e) => e.target.closest('dialog').close()}>Cancel</button>${more && html`<span class="push">${more}</span>`}`}>
    <form id=${id} noValidate onSubmit=${(e) => { e.preventDefault(); if (!busy) run(); }}><${Errors} error=${error}>${children}
      ${error && !placed && html`<p class="wrong" role="alert"><${Icon} name="critical" size=${14} />${error.message}</p>`}</${Errors}></form>
  </${Dialog}>`;
}
