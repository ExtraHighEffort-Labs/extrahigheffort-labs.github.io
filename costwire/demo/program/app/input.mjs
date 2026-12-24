// Reading what someone typed into a form, a command or an import. One place, so an amount or a
// date is understood the same way everywhere, and a mistake gets a sentence instead of a guess.

import { parseAmount } from '../engine/money.mjs';
import { isDay } from '../engine/days.mjs';
import { currencyCode, readUnit } from '../engine/units.mjs';
import { UserError } from './errors.mjs';

export const ENVIRONMENTS = ['production', 'staging', 'development'];
const PERIODS = ['day', 'week', 'month', 'quarter', 'year'];

export const cleanText = (value, max = 300) => String(value ?? '').replace(/\p{Cc}+/gu, ' ').trim().slice(0, max);
/** Notes keep their line breaks. */
export const cleanNote = (value, max = 2000) => String(value ?? '').replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]+/gu, ' ').trim().slice(0, max);

export function needText(value, field, what, max = 120) {
  const text = cleanText(value, max);
  if (!text) throw new UserError(`${what} is missing.`, { field });
  return text;
}

/** An amount above zero, in billionths. */
export function needAmount(value, field = 'amount', { zero = false } = {}) {
  let amount;
  try {
    amount = parseAmount(typeof value === 'string' ? value.trim() : value);
  } catch {
    throw new UserError('Enter an amount, like 25 or 12.50.', { field });
  }
  if (amount < 0n || (amount === 0n && !zero)) throw new UserError('Enter an amount above zero.', { field });
  return amount;
}

export function needCurrency(value, field = 'currency') {
  const code = currencyCode(value);
  if (!code) throw new UserError('Choose a currency, like USD.', { field });
  return code;
}

export function needUnit(value, field = 'unit') {
  const unit = readUnit(value);
  if (!unit) throw new UserError('Choose a currency.', { field });
  return unit;
}

export function needDay(value, field, what = 'The date') {
  if (!isDay(value)) throw new UserError(/^\d{4}-\d\d-\d\d$/.test(value) ? `${what} is not a day CostWire can count with.` : `${what} looks like 2026-12-31.`, { field });
  return value;
}

export const maybeDay = (value, field, what) => (value === undefined || value === null || value === '' ? null : needDay(value, field, what));

export function oneOf(list, value, field, message) {
  if (!list.includes(value)) throw new UserError(message ?? `Choose one of: ${list.join(', ')}.`, { field });
  return value;
}

export const maybeEnvironment = (value) => (value === undefined || value === null || value === '' ? null : oneOf(ENVIRONMENTS, value, 'environment', 'An environment is production, staging or development.'));

/** How often something repeats: { period, every }, or nulls for once. */
export function readCadence(input) {
  const period = input.period === undefined || input.period === null || input.period === '' || input.period === 'once' ? null : oneOf(PERIODS, input.period, 'period', 'Choose how often it repeats.');
  if (!period) return { period: null, every: null };
  const every = input.every === undefined || input.every === null || input.every === '' ? 1 : Number(input.every);
  if (!Number.isInteger(every) || every < 1 || every > 366) throw new UserError('Repeat every 1 to 366.', { field: 'every' });
  return { period, every };
}

export const describeCadence = ({ period, every }) => {
  if (!period) return 'Once';
  if ((every ?? 1) === 1) return { day: 'Every day', week: 'Every week', month: 'Every month', quarter: 'Every quarter', year: 'Every year' }[period];
  return `Every ${every} ${period}s`;
};
