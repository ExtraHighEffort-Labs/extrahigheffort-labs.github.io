import { readFileSync } from '../../node/fs.js';
import path from '../../node/path.js';
import { ROOT } from './paths.mjs';

export const VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
