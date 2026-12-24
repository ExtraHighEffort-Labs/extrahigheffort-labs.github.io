// What every page needs to know: where things stand, and which day it is. Asked for again and
// again, so a window that is left open stays true.
import { again, refresh } from './api.js';
import { useData } from './hooks.js';
import { createContext, useContext, useEffect, useRef } from './html.js';

const Shared = createContext(null);
export const Provided = Shared.Provider;
/** @returns {{ state: object, choices: object, today: string, now: string, demo: boolean, readOnly: boolean, can: boolean }} */
export const useApp = () => useContext(Shared);

const RUNNING = 1500;
const AWAY = 3000;
const QUIET = 30_000;

/**
 * The state of the server, kept up to date. When its data changed or a new day began, so does every page. `updated`
 * says that the program behind the page is another version than the page itself.
 */
export function useLive() {
  const { data, error } = useData('/state');
  const seen = useRef(null);
  const loaded = useRef(null);
  loaded.current ??= data?.version ?? null;
  const running = Boolean(data?.sync.running);
  const away = error?.code === 'offline';
  const stand = data ? `${data.revision} ${data.today}` : null;
  useEffect(() => {
    if (stand === null) return;
    if (seen.current !== null && seen.current !== stand) refresh();
    seen.current = stand;
  }, [stand]);
  useEffect(() => {
    let timer = null;
    const ask = async () => { await again('/state'); plan(); };
    const plan = () => { clearTimeout(timer); if (document.visibilityState !== 'hidden') timer = setTimeout(ask, away ? AWAY : running ? RUNNING : QUIET); };
    const seenAgain = () => { if (document.visibilityState === 'hidden') clearTimeout(timer); else ask(); };
    plan();
    document.addEventListener('visibilitychange', seenAgain);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', seenAgain); };
  }, [running, away]);
  return { state: data, error, updated: Boolean(data) && data.version !== loaded.current };
}

/** The title of the window. */
export function useTitle(title) {
  useEffect(() => { document.title = title ? `${title} · CostWire` : 'CostWire'; }, [title]);
}
