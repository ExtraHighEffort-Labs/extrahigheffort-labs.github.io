// Shared field labels, tables, request state and feedback for the financial tools.
import { html, useId, useState } from '../lib/html.js';
import { useAction } from '../lib/hooks.js';
import { post, refresh } from '../lib/api.js';
import { amount, money } from '../lib/format.js';
import { abs } from '/costwire/demo/program/engine/money.mjs';

export function cash(value, unit) {
  if (value == null) return 'Unknown';
  const n = amount(value);
  return money(n, unit, n !== 0n && abs(n) < 100_000n ? { places: 9 } : {});
}
export const pct = (n) => n == null ? '—' : `${n}%`;
export function Field({ label, value, set, options, type = 'text', ...more }) {
  const id = useId();
  const attributes = { id, value, class: 'input', onInput: (e) => set(e.target.value), ...more };
  return html`<div class="fin-field"><label for=${id}>${label}</label>
    ${options ? html`<select ...${attributes}>${options.map((option) => {
      const [v, name] = Array.isArray(option) ? option : [option, option];
      return html`<option value=${v}>${name}</option>`;
    })}</select>` : type === 'textarea' ? html`<textarea ...${attributes} />` : html`<input type=${type} ...${attributes} />`}
  </div>`;
}

export function Grid({ title, cols, rows }) {
  return html`<div class="fin-scroll" tabindex="0" role="region" aria-label=${title}><table>
    <caption>${title}</caption><thead><tr>${cols.map((v) => html`<th scope="col">${v}</th>`)}</tr></thead>
    <tbody>${rows.map(([first, ...rest]) => html`<tr><th scope="row">${first}</th>${rest.map((v) => html`<td>${v ?? '—'}</td>`)}</tr>`)}</tbody>
  </table></div>`;
}

export const Metrics = ({ items }) => html`<dl class="fin-metrics">${items.map(([key, value]) => html`<div><dt>${key}</dt><dd>${value ?? '—'}</dd></div>`)}</dl>`;

export function useSave(path) {
  const [status, set] = useState('');
  const [save, { busy, error }] = useAction(async (body, note = 'Saved on this computer.') => {
    set('');
    const data = await post(path, body);
    await refresh();
    set(note);
    return data;
  });
  return { save, busy, notice: html`<div role="status" class=${error ? 'bad' : 'soft'}>${error?.message ?? (busy ? 'Saving…' : status)}</div>` };
}

export function ImportText({ label, set, accept = '.csv' }) {
  const [error, show] = useState('');
  const id = useId();
  return html`<div class="fin-field"><label for=${id}>${label}</label><input id=${id} type="file" accept=${accept} onChange=${async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    show('');
    if (file.size > 900000) return show('Choose a file smaller than 900 KB.');
    try { await set(await file.text()); } catch { show('Check the file format.'); }
  }} />${error && html`<p class="bad" role="alert">${error}</p>`}</div>`;
}
