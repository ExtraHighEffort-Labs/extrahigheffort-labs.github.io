// Templates that look like HTML: html`<p class="note">${text}</p>`. Values are never read as
// HTML, so a project called "<b>" is shown as that.
import { h } from '/costwire/demo/vendor/preact.js';
import htm from '/costwire/demo/vendor/htm.js';

export const html = htm.bind(h);
export { createContext, Fragment, render } from '/costwire/demo/vendor/preact.js';
export { useCallback, useContext, useEffect, useErrorBoundary, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from '/costwire/demo/vendor/hooks.js';

/** Class names from words and conditions: cx('row', open && 'is-open'). */
export const cx = (...names) => names.filter(Boolean).join(' ') || undefined;
