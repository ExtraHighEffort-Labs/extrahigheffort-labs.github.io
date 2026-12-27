import { cx, html } from '../lib/html.js';
import shapes from './icon-shapes.js';
import logos from './logos.js';

/** An icon. It says nothing by itself: the word next to it, or the name of its button, does. */
export function Icon({ name, size = 16, class: extra }) {
  return html`<svg class=${extra} width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    ${(shapes[name] ?? shapes.box).map(([Tag, attributes]) => html`<${Tag} ...${attributes} />`)}
  </svg>`;
}

// A service without a logo is shown by two letters, like an element. Only names that would read wrong are listed.
const LETTERS = { openai: 'OA', anthropic: 'Cl', xai: 'xA', deepseek: 'DS', openrouter: 'OR', google: 'GC', aws: 'AW', cloudflare: 'CF', digitalocean: 'DO', github: 'GH', resend: 'Rs' };

/** The letters of a provider, or of a service known from files: "own:Google Ads" is GA. */
export function lettersOf(provider) {
  if (LETTERS[provider]) return LETTERS[provider];
  const words = String(provider ?? '?').replace(/^own:/, '').split(/[\s._/-]+/).filter(Boolean);
  const [first = '?', second] = [...(words[0] ?? '')];
  const latin = /^\p{Script=Latin}$/u;
  const next = words[1] ? [...words[1]][0].toUpperCase() : second?.toLowerCase();
  // Other scripts have wider letters: one is enough.
  return first.toUpperCase() + (next && latin.test(first) && /^[\p{Script=Latin}\d]$/u.test(next) ? next : '');
}

/** The mark of a provider: its logo, or two letters. "fixed" is a cost without one: `icon` says what kind. */
export function Mark({ provider, icon = 'costs', class: extra }) {
  const [size, ...parts] = logos[provider] ?? [];
  if (!size) return html`<span class=${cx('mark', extra)} aria-hidden="true">${provider === 'fixed' ? html`<${Icon} name=${icon} />` : html`<span>${lettersOf(provider)}</span>`}</span>`;
  return html`<span class=${cx('mark logo', extra)} aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" style=${{ '--k': size }}>
    ${parts.map(([d, color, dark]) => html`<path d=${d} style=${color && { fill: dark ? `light-dark(${color}, ${dark})` : color }} />`)}
  </svg></span>`;
}

/** What a project wears. "none" is what belongs to no project. `tip` names it when nothing else does. */
export function Badge({ project, class: extra, tip }) {
  if (!project || project.key === 'none') return html`<span class=${cx('badge none', extra)} aria-hidden="true"><${Icon} name="help" /></span>`;
  return html`<span class=${cx('badge', extra)} style=${{ '--c': `var(--c-${project.color ?? 'gray'})` }} data-tip=${tip ? project.name : undefined} aria-hidden="true"><${Icon} name=${project.icon ?? 'box'} /></span>`;
}

/** The wire: a line that ends where things stand now. */
export function Logo({ size = 20 }) {
  return html`<svg width=${size} height=${size} viewBox="0 0 256 256" aria-hidden="true">
    <rect x="4" y="4" width="248" height="248" rx="68" fill="var(--brand)" />
    <path d="M185 64H91L61 94V166L89 194H185" fill="none" stroke="white" stroke-width="24" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="185" cy="64" r="22" fill="#aef6e3" />
  </svg>`;
}
