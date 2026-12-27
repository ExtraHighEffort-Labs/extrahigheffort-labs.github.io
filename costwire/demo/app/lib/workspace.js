// Workspace scope lives in links. Saved preferences contain only display choices.
import { address } from './api.js';
import { isMoney } from './format.js';
import { useRoute } from './router.js';
import { useRef } from './html.js';
import { useData, useRemembered } from './hooks.js';
import { addMonths, monthStart } from '/costwire/demo/program/engine/days.mjs';

const MONTHLY = ['/simulate', '/savings', '/customers'];
const section = (path) => '/' + path.split('/')[1];
const focused = (path) => [...MONTHLY, '/spend', '/revenue', '/reports'].includes(section(path));
const detail = (path) => /^\/projects\/(?!assign$|changes$)[^/]+$/.test(path);
const dates = (query) => Object.fromEntries(['month', 'period', 'from', 'to'].filter((k) => typeof query[k] === 'string').map((k) => [k, query[k]]));

export function useWorkspace(state) {
  const { path, query } = useRoute();
  const index = useData(state && state.counts.projects ? '/projects' : null);
  const list = index.data?.projects ?? [];
  const [mode, setMode] = useRemembered('workspace-mode', 'auto');
  const [closed, setClosed] = useRemembered('navigation-groups', []);
  const groups = Array.isArray(closed) ? closed : [];
  const last = useRef({ project: '', dates: {} });
  const isDetail = detail(path);
  const global = !isDetail && !focused(path) && path !== '/';
  const project = isDetail ? path.split('/')[2] : global ? last.current.project
    : typeof query.project === 'string' && query.project !== 'none' ? query.project : '';
  const range = global ? last.current.dates : dates(query);
  const currency = global ? last.current.currency : typeof query.currency === 'string' ? query.currency : undefined;
  // Spend draws the first unit of the filtered ledger. Pass the selected currency
  // as a visible, removable filter so the chart and headline always agree.
  const requested = section(path) === '/spend' ? query.unit : query.display;
  const display = global ? last.current.display : typeof requested === 'string' && isMoney(requested) ? requested : undefined;
  const selected = list.find((p) => p.key === project);
  const key = index.data && !selected ? '' : project;
  if (!global) last.current = { project: key, dates: range, currency, display };

  // Only questions supported by a destination travel with it. A project switch never opens an
  // unrelated line item, edit dialog or account from the previous question.
  const to = (target, choice = key) => {
    const route = target === '/' && choice ? `/projects/${choice}` : target;
    if (!focused(route) && !detail(route) && route !== '/') return route;
    const month = range.period === 'last_month' && state ? addMonths(monthStart(state.today), -1).slice(0, 7) : range.month ?? range.to?.slice(0, 7);
    const date = MONTHLY.includes(route) ? { month } : range;
    const reporting = currency === 'none' ? null : currency ?? state?.settings.view.currency;
    const unit = reporting && !MONTHLY.includes(route) ? undefined : display;
    return address(route, { ...date, project: focused(route) ? choice || null : null, currency,
      ...(section(route) === '/spend' ? { unit } : { display: unit }) });
  };
  return { list, key, selected, global, isDetail, to, mode, setMode, groups, setClosed, section: section(path).slice(1) || 'home',
    switchTo: (id) => to(focused(path) ? (path === '/spend/changes' ? path : section(path)) : '/', id) };
}
