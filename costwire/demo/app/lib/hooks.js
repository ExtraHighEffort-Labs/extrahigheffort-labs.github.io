import { address, peek, watch } from './api.js';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from './html.js';

const useRedraw = () => useReducer((n) => n + 1, 0)[1];

/**
 * An answer of the server, kept up to date.
 *
 * While another question is on its way the last answer stays on screen, marked as `old`, so
 * nothing jumps. Pass null to ask nothing.
 */
export function useData(path, query) {
  const key = path === null ? null : address(path, query);
  const redraw = useRedraw();
  const last = useRef(null);
  useEffect(() => (key === null ? undefined : watch(key, redraw)), [key]);
  const entry = key === null ? null : peek(key);
  if (entry?.data !== undefined) last.current = { path, data: entry.data };
  const fallback = last.current?.path === path ? last.current.data : undefined;
  const data = entry?.data ?? fallback;
  return { data, error: entry?.error ?? null, old: entry?.data === undefined && fallback !== undefined, waiting: Boolean(entry?.waiting) };
}

/** Run something that may fail and keep what it said: [run, { busy, error }, clear]. */
export function useAction(task) {
  const [state, set] = useState({ busy: false, error: null });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = async (...args) => {
    set({ busy: true, error: null });
    try {
      const result = await task(...args);
      if (alive.current) set({ busy: false, error: null });
      return result;
    } catch (error) {
      if (error.name !== 'ApiError') console.error(error);
      if (alive.current) set({ busy: false, error });
      return undefined;
    }
  };
  return [run, state, () => set({ busy: false, error: null })];
}

/** The width of an element in pixels, 0 before it is known. */
export function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    setWidth(Math.floor(element.getBoundingClientRect().width));
    if (!globalThis.ResizeObserver) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** A value that waits until typing pauses. */
export function useSettled(value, wait = 200) {
  const [settled, set] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => set(value), wait);
    return () => clearTimeout(timer);
  }, [value, wait]);
  return settled;
}

/** Remembered in this browser only: how something is shown, never what it costs. */
export function useRemembered(name, initial) {
  const key = `costwire:${name}`;
  const [value, set] = useState(() => {
    try {
      const text = localStorage.getItem(key);
      return text === null ? initial : JSON.parse(text);
    } catch {
      return initial;
    }
  });
  const change = useCallback((next) => {
    set(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Storage is switched off: remembered until the page is closed.
    }
  }, [key]);
  return [value, change];
}
