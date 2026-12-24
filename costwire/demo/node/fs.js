// The demo lives in memory. The one file it reads is package.json, for its version.
import { PACKAGE } from '../package.js';

const none = () => { throw new Error('The demo has no files.'); };

export const existsSync = () => false;
export const readFileSync = (file) => (String(file).endsWith('/package.json') ? JSON.stringify(PACKAGE) : none());
export const statSync = (file, { throwIfNoEntry = true } = {}) => (throwIfNoEntry ? none() : undefined);
export { none as chmodSync, none as copyFileSync, none as mkdirSync, none as readdirSync, none as renameSync, none as rmSync, none as writeFileSync };
