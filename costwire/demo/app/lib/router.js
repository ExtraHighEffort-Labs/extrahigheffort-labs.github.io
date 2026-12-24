// Addresses. Every view has one, so it can be linked to, kept and gone back to.
import { address, base } from './api.js';
import { useEffect, useReducer } from './html.js';

const listeners = new Set();
let current = read();

function read() {
  const { pathname, search } = globalThis.location ?? { pathname: '/', search: '' };
  const path = (pathname.startsWith(base) ? pathname.slice(base.length) : pathname).replace(/\/+$/, '') || '/';
  const query = {};
  for (const [key, value] of new URLSearchParams(search)) query[key] = key in query ? [].concat(query[key], value) : value;
  return { path, query, key: `${path}${search}` };
}

const tell = () => { for (const listener of listeners) listener(); };

/** The address inside the browser: with the demo's prefix when this is the demo. */
export const href = (path, query) => `${base}${address(path, query)}`;

// A cost, a budget or an alert opens next to its list, which stays where it is.
const BESIDE = /^\/(costs|revenue|budgets|alerts)(?:\/[^/]+)?$/;
export const beside = (a, b) => BESIDE.test(a) && BESIDE.exec(a)[1] === BESIDE.exec(b)?.[1];

export function go(target, { replace = false, keepScroll = replace } = {}) {
  const url = target.startsWith(base || '/') && base ? target : `${base}${target}`;
  if (`${location.pathname}${location.search}` === url) return;
  if (!replace) history.replaceState({ ...history.state, scroll: scrollY }, '');
  history[replace ? 'replaceState' : 'pushState'](replace ? history.state : { scroll: 0 }, '', url);
  const before = current.path;
  current = read();
  tell();
  if (!keepScroll && current.path !== before && !beside(before, current.path)) scrollTo(0, 0);
}

/** Change what the address asks for and leave the rest: ask({ project: 'prj_1', offset: null }). */
export function ask(changes, options = { replace: true }) {
  go(href(current.path, { ...current.query, ...changes }), options);
}

export function startRouter() {
  history.scrollRestoration = 'manual';
  addEventListener('popstate', () => {
    current = read();
    tell();
    const { scroll = 0 } = history.state ?? {};
    requestAnimationFrame(() => scrollTo(0, scroll));
  });
  // Plain links work everywhere; the ones to our own pages do not load the page again.
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.target || link.hasAttribute('download') || link.origin !== location.origin) return;
    const inside = base ? link.pathname === base || link.pathname.startsWith(`${base}/`) : !/^\/(demo|api)(\/|$)/.test(link.pathname);
    if (!inside) return;
    event.preventDefault();
    go(`${link.pathname}${link.search}`);
  });
}

export function useRoute() {
  const [, redraw] = useReducer((n) => n + 1, 0);
  useEffect(() => { listeners.add(redraw); return () => listeners.delete(redraw); }, []);
  return current;
}

/**
 * '/projects/prj_1' with '/projects/:id' → { id: 'prj_1' }, or null.
 */
export function fits(pattern, path) {
  const want = pattern.split('/');
  const have = path.split('/');
  if (want.length !== have.length) return null;
  const values = {};
  for (const [i, part] of want.entries()) {
    if (!part.startsWith(':')) {
      if (part !== have[i]) return null;
      continue;
    }
    try {
      values[part.slice(1)] = decodeURIComponent(have[i]);
    } catch {
      return null; // a broken %-code
    }
  }
  return values;
}
