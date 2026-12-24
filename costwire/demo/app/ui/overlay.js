// Everything that opens on top of the page: menus, windows, hints and short messages.
// They are the browser's own <dialog> and popover, which keep the focus where it belongs, close
// with Escape and cannot be covered by something else.
import { cx, html, useEffect, useId, useLayoutEffect, useRef, useState } from '../lib/html.js';
import { Icon } from './icon.js';

const GAP = 4;

/** Next to its button, on the side with more room. */
function place(pop, button, align) {
  const at = button.getBoundingClientRect();
  const wide = innerWidth;
  const high = innerHeight;
  const below = high - at.bottom - GAP * 2;
  const above = at.top - GAP * 2;
  const up = below < 260 && above > below;
  Object.assign(pop.style, up ? { top: 'auto', bottom: `${high - at.top + GAP}px` } : { bottom: 'auto', top: `${at.bottom + GAP}px` });
  pop.style.maxHeight = `${Math.max(140, Math.min(up ? above : below, 540))}px`;
  const toEnd = align === 'end' || at.left + 300 > wide;
  Object.assign(pop.style, toEnd ? { left: 'auto', right: `${Math.max(8, wide - at.right)}px` } : { right: 'auto', left: `${Math.max(8, at.left)}px` });
}

const reachable = (box) => [...box.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled)')].filter((e) => e.offsetParent !== null || e.getClientRects().length);

/**
 * A button that opens a list. `children` may be a function: it gets a way to close the menu, and
 * is only drawn while the menu is open.
 */
export function Menu({ class: extra = 'icon-button', label, tip, children, align = 'start', button, wide }) {
  const id = useId();
  const pop = useRef(null);
  const trigger = useRef(null);
  const [open, setOpen] = useState(false);
  const close = () => pop.current?.hidePopover();

  const before = (event) => { if (event.newState === 'open') { place(pop.current, trigger.current, align); setOpen(true); } };
  const after = (event) => {
    if (event.newState === 'closed') return setOpen(false);
    // Opened with the keyboard: go to the first choice. A search field takes the focus by itself.
    if (trigger.current.matches(':focus-visible')) reachable(pop.current)[0]?.focus();
    return undefined;
  };
  const keys = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const ends = { Home: 0, End: -1 }[event.key];
    if (step === undefined && (ends === undefined || event.target.matches('input[type="search"], input[type="text"], input[type="date"]'))) return;
    const items = reachable(pop.current);
    const at = items.indexOf(document.activeElement);
    const next = step === undefined ? items.at(ends) : items[(at + step + items.length) % items.length];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  return html`
    <button ref=${trigger} type="button" class=${extra} popovertarget=${id} aria-expanded=${String(open)} aria-label=${label} data-tip=${tip ?? label}>${button}</button>
    <div ref=${pop} id=${id} class=${cx('pop', wide && 'wide')} popover="auto" onBeforeToggle=${before} onToggle=${after} onKeyDown=${keys}>${open && (typeof children === 'function' ? children(close) : children)}</div>`;
}

/** One line of a menu. With `href` it goes somewhere, otherwise it does something. */
export function Item({ icon, children, end, danger, disabled, href, onClick, close }) {
  const inside = html`${icon && html`<${Icon} name=${icon} />`}<span class="cut">${children}</span>${end && html`<span class="end">${end}</span>`}`;
  const act = (event) => { close?.(); onClick?.(event); };
  return href
    ? html`<a class="item" href=${href} onClick=${act}>${inside}</a>`
    : html`<button type="button" class=${cx('item', danger && 'danger')} disabled=${disabled} onClick=${act}>${inside}</button>`;
}

const outside = (event, box) => {
  const r = box.getBoundingClientRect();
  return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
};

/**
 * A window over the page.
 *
 * @param {object} props
 * @param {string} props.title
 * @param {() => void} props.onClose
 * @param {boolean} [props.side]    along the right edge, for things that are read next to the page
 * @param {boolean} [props.unsaved] ask before what was typed is thrown away
 */
export function Dialog({ title, onClose, children, footer, side, wide, unsaved, lead }) {
  const id = useId();
  const box = useRef(null);
  const pressed = useRef(false);
  const [asking, setAsking] = useState(false);
  useLayoutEffect(() => {
    const dialog = box.current;
    dialog.showModal();
    // A window with a form opens at its first field, not at the button that closes it.
    if (!dialog.querySelector('[autofocus]')) dialog.querySelector('.body form :is(input, select, textarea):not([type="hidden"], :disabled)')?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, []);
  const leave = () => (unsaved && !asking ? setAsking(true) : box.current.close());
  return html`<dialog ref=${box} class=${cx('dialog', side && 'side', wide && 'wide')} aria-labelledby=${id}
      onClose=${(event) => { if (event.target === box.current) onClose(); }}
      onCancel=${(event) => { if (event.target === box.current && unsaved && !asking) { event.preventDefault(); setAsking(true); } }}
      onPointerDown=${(event) => { pressed.current = event.target === box.current && outside(event, box.current); }}
      onPointerUp=${(event) => { if (pressed.current && outside(event, box.current)) leave(); pressed.current = false; }}>
    <header>${lead}<h1 id=${id}>${title}</h1><button type="button" class="icon-button" aria-label="Close" onClick=${leave}><${Icon} name="close" /></button></header>
    <div class="body">
      ${asking && html`<${Leaving} stay=${() => setAsking(false)} leave=${() => box.current.close()} />`}
      ${children}
    </div>
    ${footer && html`<footer>${footer}</footer>`}
  </dialog>`;
}

function Leaving({ stay, leave }) {
  const button = useRef(null);
  useEffect(() => { button.current?.focus(); button.current?.scrollIntoView({ block: 'nearest' }); }, []);
  return html`<div class="notice warn" role="alert">
    <${Icon} name="warning" />
    <div><strong>What you changed is not saved yet.</strong><div class="form-foot"><button ref=${button} type="button" class="button edge small" onClick=${stay}>Keep editing</button><button type="button" class="button plain small" onClick=${leave}>Close without saving</button></div></div>
  </div>`;
}

/** A question before something that is hard to undo. The safe answer has the focus. */
export function Confirm({ title, children, yes, danger = true, busy, error, onYes, onClose }) {
  return html`<${Dialog} title=${title} onClose=${onClose} footer=${html`
      <button type="button" class=${cx('button', danger ? 'danger' : 'main')} disabled=${busy} onClick=${onYes}>${yes}</button>
      <button type="button" class="button edge" autofocus onClick=${onClose}>Cancel</button>`}>
    <div class="prose">${children}</div>
    ${error && html`<p class="wrong" role="alert"><${Icon} name="critical" size=${14} />${error.message}</p>`}
  </${Dialog}>`;
}

/** An explanation behind a small button, for what most people need only once. */
export function Hint({ label = 'More about this', children }) {
  return html`<${Menu} class="icon-button small" label=${label} button=${html`<${Icon} name="help" size=${14} />`}>
    <div class="hint prose">${children}</div>
  </${Menu}>`;
}

// ---------- Names of buttons that only show an icon ----------

/** One hint for the whole page, shown for whatever has data-tip. */
// A name that did not fit is said in full.
const cutShort = (el) => {
  const name = el.closest?.('.cut') ?? (el.matches?.('a, button') ? el.querySelector('.cut') : null);
  return name && name.scrollWidth > name.clientWidth + 1 ? name : null;
};

export function Tips() {
  const box = useRef(null);
  useEffect(() => {
    let timer = null;
    let shown = null;
    const hide = () => { clearTimeout(timer); timer = null; if (shown) { shown = null; if (box.current?.matches(':popover-open')) box.current.hidePopover(); } };
    const show = (target, wait) => {
      hide();
      timer = setTimeout(() => {
        const tip = box.current;
        if (!target.isConnected || !tip || target.getAttribute('aria-expanded') === 'true') return;
        shown = target;
        tip.textContent = target.dataset.tip ?? target.textContent.replace(/\s+/g, ' ').trim();
        tip.showPopover();
        const at = target.getBoundingClientRect();
        const size = tip.getBoundingClientRect();
        const under = at.bottom + 6 + size.height < innerHeight;
        tip.style.left = `${Math.max(6, Math.min(innerWidth - size.width - 6, at.left + at.width / 2 - size.width / 2))}px`;
        tip.style.top = `${under ? at.bottom + 6 : at.top - size.height - 6}px`;
      }, wait);
    };
    const over = (event) => {
      const target = event.target.closest?.('[data-tip]') ?? cutShort(event.target);
      if (event.type === 'focusin') return target && event.target.matches(':focus-visible') ? show(target, 150) : hide();
      if (event.pointerType === 'touch' || target === shown) return undefined;
      return target ? show(target, 450) : event.target.closest?.('.tip') ? undefined : hide();
    };
    const key = (event) => { if (event.key === 'Escape') hide(); };
    const options = { capture: true, passive: true };
    for (const type of ['pointerover', 'focusin']) document.addEventListener(type, over, options);
    for (const type of ['pointerdown', 'scroll', 'focusout']) document.addEventListener(type, hide, options);
    document.addEventListener('keydown', key, options);
    return () => {
      hide();
      for (const type of ['pointerover', 'focusin']) document.removeEventListener(type, over, options);
      for (const type of ['pointerdown', 'scroll', 'focusout']) document.removeEventListener(type, hide, options);
      document.removeEventListener('keydown', key, options);
    };
  }, []);
  return html`<div ref=${box} class="tip" popover="manual" aria-hidden="true"></div>`;
}

// ---------- Short messages ----------

let announce = () => {};
/** Say that something worked. What it did can always be seen on the page as well. */
export const say = (text, action = null) => announce({ text, action, id: Math.random() });

/** A button that puts a text on the clipboard. */
export function Copy({ text, label }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      say('Copied');
    } catch {
      say('The browser did not allow copying');
    }
  };
  return html`<button type="button" class="icon-button small" aria-label=${label} data-tip="Copy" onClick=${copy}><${Icon} name="copy" size=${14} /></button>`;
}

export function Toasts() {
  const [message, set] = useState(null);
  const box = useRef(null);
  useEffect(() => { announce = set; return () => { announce = () => {}; }; }, []);
  useEffect(() => {
    if (!message) return undefined;
    box.current?.showPopover?.();
    const timer = setTimeout(() => set(null), message.action ? 9000 : 4000);
    return () => clearTimeout(timer);
  }, [message]);
  return html`
    <div class="hear" role="status">${message?.text}</div>
    ${message && html`<div key=${message.id} ref=${box} class="toast" popover="manual"><${Icon} name="done" /><span>${message.text}</span>
      ${message.action && html`<button type="button" onClick=${() => { set(null); message.action.run(); }}>${message.action.text}</button>`}</div>`}`;
}
