// Exact amounts.
//
// Every amount, in any unit, is a BigInt count of billionths (1e-9) of that unit: $1 is
// 1_000_000_000n. Providers bill in fractions of a cent, and floating point turns ten
// thousand $0.10 charges into $1,000.0000000001588. Integers do not drift, and SQLite
// stores and sums them exactly.
//
// Rounding happens in two places only:
//   - parsing, when a provider sends more than nine decimals (half to even)
//   - display, in format.mjs and in the browser (half away from zero, like Intl.NumberFormat)

export const DECIMALS = 9;
export const ONE = 1_000_000_000n;

// SQLite INTEGER is a signed 64-bit number, so one record holds up to about 9.2 billion units.
// Sums are not records: they are added up as BigInt and may be larger.
export const LARGEST = 9_223_372_036_854_775_807n;

export class AmountError extends Error {
  constructor(message, value) {
    super(message);
    this.name = 'AmountError';
    this.value = value;
  }
}

const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/;

/**
 * Read a decimal string or a finite number as an exact amount.
 *
 * `shift` moves the decimal point: -2 reads cents as dollars. Anything that is not plainly a
 * number throws. A missing or malformed amount is never zero. `sum: true` reads a total that is
 * shown or worked with but never stored, which may be larger than a record can hold.
 *
 * @param {string|number} value
 * @param {{ shift?: number, sum?: boolean }} [options]
 * @returns {bigint}
 */
export function parseAmount(value, options) {
  return parseDetailed(value, options).amount;
}

/**
 * Like parseAmount, but also says whether anything was rounded away, so the caller can keep
 * the provider's own text next to the stored amount.
 */
export function parseDetailed(value, { shift = 0, sum: isSum = false } = {}) {
  let text;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new AmountError('Amount is not a finite number', value);
    text = String(value); // the shortest text that reads back as the same number
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    throw new AmountError(value == null ? 'Amount is missing' : 'Amount is not a number', value);
  }

  const match = DECIMAL.exec(text);
  if (!match || (!match[2] && !match[3])) {
    throw new AmountError(text === '' ? 'Amount is empty' : 'Amount is not a number', value);
  }
  const [, sign, whole, fraction = '', exponent = '0'] = match;

  // value = digits × 10^power
  const digits = BigInt(whole + fraction || '0');
  const power = Number(exponent) - fraction.length + shift + DECIMALS;
  if (digits === 0n) return { amount: 0n, exact: true };

  let amount;
  let exact = true;
  if (power >= 0) {
    if (power > 40) throw new AmountError('Amount is too large', value);
    amount = digits * 10n ** BigInt(power);
  } else {
    const divisor = 10n ** BigInt(-power);
    amount = divRound(digits, divisor);
    exact = digits % divisor === 0n;
  }
  if (sign === '-') amount = -amount;
  if (!isSum && (amount > LARGEST || amount < -LARGEST)) throw new AmountError('Amount is too large', value);
  return { amount, exact };
}

/** Integer division rounded half to even. The divisor must be positive. */
export function divRound(numerator, divisor) {
  if (divisor <= 0n) throw new RangeError('Divisor must be positive');
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  let quotient = n / divisor;
  const twice = (n % divisor) * 2n;
  if (twice > divisor || (twice === divisor && quotient % 2n === 1n)) quotient += 1n;
  return negative ? -quotient : quotient;
}

/** amount × numerator ÷ denominator, rounded once. */
export const scale = (amount, numerator, denominator) => divRound(amount * BigInt(numerator), BigInt(denominator));

/**
 * Divide an amount in proportion to weights so that the parts add up to it exactly.
 *
 * Every part is rounded down, then the leftover billionths go to the largest remainders, ties
 * to the earlier part. Weights are non-negative integers with a positive sum.
 *
 * @param {bigint} total
 * @param {Array<bigint|number>} weights
 * @returns {bigint[]}
 */
export function split(total, weights) {
  const w = weights.map((x) => BigInt(x));
  let sum = 0n;
  for (const x of w) {
    if (x < 0n) throw new RangeError('Weights cannot be negative');
    sum += x;
  }
  if (sum === 0n) throw new RangeError('Weights add up to zero');

  const negative = total < 0n;
  const amount = negative ? -total : total;
  const parts = [];
  const remainders = [];
  let given = 0n;
  for (let i = 0; i < w.length; i++) {
    const product = amount * w[i];
    const part = product / sum;
    parts.push(part);
    given += part;
    remainders.push([product % sum, i]);
  }
  let left = amount - given;
  if (left > 0n) {
    remainders.sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] > b[0] ? -1 : 1));
    for (const [, i] of remainders) {
      if (left === 0n) break;
      parts[i] += 1n;
      left -= 1n;
    }
  }
  return negative ? parts.map((p) => -p) : parts;
}

/** The exact value as plain decimal text: 1500000000n → "1.5". */
export function toDecimal(amount) {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const whole = abs / ONE;
  const fraction = String(abs % ONE).padStart(DECIMALS, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Rounded for display, half away from zero: (1005000000n, 2) → "1.01". */
export function toFixed(amount, places = 2) {
  const keep = Math.max(0, Math.min(places, DECIMALS));
  const unit = 10n ** BigInt(DECIMALS - keep);
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const rounded = (abs + unit / 2n) / unit;
  const base = 10n ** BigInt(keep);
  const text = keep ? `${rounded / base}.${String(rounded % base).padStart(keep, '0')}` : String(rounded);
  return negative && rounded !== 0n ? `-${text}` : text;
}

/** For drawing and ratios only. Never add these up. */
export const toNumber = (amount) => Number(amount) / 1e9;

export const abs = (a) => (a < 0n ? -a : a);
export const min = (a, b) => (a < b ? a : b);
export const max = (a, b) => (a > b ? a : b);
export const sum = (amounts) => {
  let total = 0n;
  for (const a of amounts) total += a;
  return total;
};

// SQLite's SUM() fails once a total passes 64 bits. Summing the whole units and the billionths
// separately cannot: use sumSql('amount') in the query and fromParts(row.whole, row.part) here.
export const sumSql = (column) => `SUM(${column} / 1000000000) AS whole, SUM(${column} % 1000000000) AS part`;
// One amount at a time is read the same way, because a JavaScript number is exact only up to nine
// million units of billionths.
export const partsSql = (column, prefix = '') => `${column} / 1000000000 AS ${prefix}whole, ${column} % 1000000000 AS ${prefix}part`;
export const fromParts = (whole, part) => BigInt(whole ?? 0) * ONE + BigInt(part ?? 0);
