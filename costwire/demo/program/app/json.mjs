// JSON for the dashboard, the API and exports. Amounts are BigInt billionths inside CostWire and
// exact decimal text outside it: "12.5", never 12.500000000000002.

import { toDecimal } from '../engine/money.mjs';

// JSON may hold these as they are, but a terminal that prints it would act on them: control
// characters beyond the first 32, and marks that turn text around.
const ACTS = /[\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

export const toJson = (value, indent = 0) => JSON.stringify(value, (key, v) => (typeof v === 'bigint' ? toDecimal(v) : v), indent)
  .replace(ACTS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
