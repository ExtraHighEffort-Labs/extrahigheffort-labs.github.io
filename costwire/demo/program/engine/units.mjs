// Units an amount can be in. Money is an ISO 4217 code in capitals; everything else (credits,
// emails, characters) is a lower-case word. The two never mix in one total, and nothing but
// money is ever converted.

import { toDecimal, toFixed, toNumber } from './money.mjs';

// Asked for every charge, so without a regular expression.
const isCapital = (code) => code > 64 && code < 91;
export const isMoney = (unit) => typeof unit === 'string' && unit.length === 3 && isCapital(unit.charCodeAt(0)) && isCapital(unit.charCodeAt(1)) && isCapital(unit.charCodeAt(2));

const KNOWN = new Set(Intl.supportedValuesOf('currency'));

/** 'usd' → 'USD'. Returns null when the text is not a currency code. */
export function currencyCode(value) {
  const text = String(value ?? '').trim();
  const code = text.toUpperCase();
  // A code Intl has not heard of still counts when it is written like one.
  return KNOWN.has(code) || isMoney(text) ? code : null;
}

/** A currency code or a lower-case unit name; null for anything else. */
export function readUnit(value) {
  const text = String(value ?? '').trim();
  return currencyCode(text) ?? (/^[a-z][a-z0-9_ ]{1,30}$/.test(text) ? text : null);
}

// Digits a currency is normally written with, from the platform's own currency data.
const digitCache = new Map();
export function currencyDigits(code) {
  if (!digitCache.has(code)) {
    let digits = 2;
    try {
      digits = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits;
    } catch {
      // Not a code Intl knows: two digits is the usual case.
    }
    digitCache.set(code, digits);
  }
  return digitCache.get(code);
}

const SYMBOL = { USD: '$', EUR: '€', GBP: '£', INR: '₹', KRW: '₩' };

const group = (text) => {
  const [whole, fraction] = text.split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  const digits = whole.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return { sign, body: fraction === undefined ? digits : `${digits}.${fraction}` };
};

/**
 * Text for terminals and exported reports: $1,234.50 · CN¥12.00 · 21,400 credits.
 * Small non-zero money keeps enough digits to not read as zero.
 */
export function formatAmount(amount, unit, { places } = {}) {
  if (amount == null) return '—';
  if (isMoney(unit)) {
    let digits = places ?? currencyDigits(unit);
    if (places === undefined && amount !== 0n && Number(toFixed(amount, digits)) === 0) digits = 4;
    const { sign, body } = group(toFixed(amount, digits));
    if (SYMBOL[unit]) return `${sign}${SYMBOL[unit]}${body}`;
    if (unit === 'CNY') return `${sign}CN¥${body}`;
    return `${sign}${body} ${unit}`;
  }
  const text = places === undefined ? toFixed(amount, amount % 1_000_000_000n === 0n ? 0 : 1) : toFixed(amount, places);
  const { sign, body } = group(text);
  return `${sign}${body}${unit ? ` ${unit}` : ''}`;
}

/** 1,930,000 tokens → '1.93 million tokens'. */
export function counted(quantity, measure) {
  const n = toNumber(quantity);
  const [by, word] = [[1e9, ' billion'], [1e6, ' million']].find(([from]) => n >= from) ?? [1, ''];
  const digits = word || (n >= 1 && n < 100) ? { maximumFractionDigits: 2 } : n >= 100 ? { maximumFractionDigits: 0 } : { maximumSignificantDigits: 3 };
  return `${(n / by).toLocaleString('en-US', digits)}${word}${measure ? ` ${measure}` : ''}`;
}

export { toDecimal };
