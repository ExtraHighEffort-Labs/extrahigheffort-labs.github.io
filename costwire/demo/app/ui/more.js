import { html } from '../lib/html.js';
import { Icon } from './icon.js';
import { Menu } from './overlay.js';

/** Everything that is not needed often, behind three dots. */
export const More = ({ label = 'More', children }) => html`<${Menu} label=${label} align="end" button=${html`<${Icon} name="more" />`}>${children}</${Menu}>`;
