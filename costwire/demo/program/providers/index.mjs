// Every provider CostWire can read. To add one, write the adapter and list it here.

import { waysIn } from './contract.mjs';
import anthropic from './anthropic.mjs';
import aws from './aws.mjs';
import cloudflare from './cloudflare.mjs';
import deepgram from './deepgram.mjs';
import deepseek from './deepseek.mjs';
import digitalocean from './digitalocean.mjs';
import elevenlabs from './elevenlabs.mjs';
import fal from './fal.mjs';
import github from './github.mjs';
import google from './google.mjs';
import minimax from './minimax.mjs';
import mongodb from './mongodb.mjs';
import openai from './openai.mjs';
import openrouter from './openrouter.mjs';
import railway from './railway.mjs';
import replicate from './replicate.mjs';
import resend from './resend.mjs';
import runpod from './runpod.mjs';
import stripe from './stripe.mjs';
import supabase from './supabase.mjs';
import together from './together.mjs';
import twilio from './twilio.mjs';
import vast from './vast.mjs';
import vercel from './vercel.mjs';
import xai from './xai.mjs';

const ALL = [
  openai, anthropic, xai, deepseek, openrouter, together, elevenlabs, deepgram, minimax,
  fal, replicate, vast, runpod,
  google, aws, cloudflare, digitalocean,
  vercel, railway, supabase, mongodb,
  twilio, resend,
  stripe, github,
];

export const PROVIDERS = new Map(ALL.map((p) => [p.id, p]));

// Providers whose API is gone. Old records keep their name; nothing can be connected.
export const RETIRED = new Map([
  ['inception', {
    id: 'inception',
    name: 'Inception',
    category: 'ai',
    why: 'Inception closes its API on December 28, 2026. It never had a balance or usage endpoint. Save your billing history from platform.inceptionlabs.ai/dashboard/billing before then.',
  }],
]);

/** A service CostWire has no connection for, only files. Its name is all there is to know about it. */
export const OWN = 'own:';
export const providerName = (id) => PROVIDERS.get(id)?.name ?? RETIRED.get(id)?.name ?? (id?.startsWith(OWN) ? id.slice(OWN.length) : id);

/** How a provider's figures arrive over time. Unknown providers settle at once. */
export function timing(id) {
  const t = PROVIDERS.get(id)?.timing;
  return { settleHours: t?.settleHours ?? 0, lagHours: t?.lagHours ?? 0 };
}

/** What stands before the dots of a placeholder like 'sk-ant-admin01-…' starts every key of that field. */
const starts = (field, text) => {
  const start = field.placeholder?.split('…')[0] ?? '';
  return field.placeholder?.includes('…') && start.length > 1 && text.startsWith(start);
};

/** The variables a provider can be set up with: [name, what it holds]. */
const variables = ALL.flatMap((provider) => [
  ...waysIn(provider).flatMap((way) => way.fields.flatMap((f) => [[f.env, { provider, field: f.name }], ...(f.older ? [[f.older, { provider, field: f.name, older: true }]] : [])])),
  ...provider.options.filter((o) => o.env).map((o) => [o.env, { provider, option: o.name }]),
]);

/**
 * What a pasted text holds: one key, several, or the lines of a .env file.
 *
 * The answer says where in the text each value stands and never repeats one, so no key is ever
 * part of an answer of the server.
 *
 * @returns {{ found: Array<{ provider: string, name: string, type: string, ref: string, older: boolean, missing: string[], problem: string|null,
 *   parts: Array<{ field?: string, option?: string, from: number, to: number }> }>, unknown: number }}
 *   `unknown` counts what looks like a value and fits nothing
 */
export function recognize(text) {
  const all = String(text ?? '');
  const groups = new Map(); // provider and name → what was found for it
  const put = (provider, ref, part) => {
    const key = `${provider.id}\n${ref}`;
    if (!groups.has(key)) groups.set(key, { provider, ref, parts: [] });
    const { parts } = groups.get(key);
    const twin = parts.findIndex((p) => p.field === part.field && p.option === part.option);
    if (twin === -1) parts.push(part);
    else if (parts[twin].older && !part.older) parts[twin] = part;
  };
  const loose = [];
  const token = (from, to) => {
    const value = all.slice(from, to);
    const id = detectProvider(value);
    // Shorter than any key: the words around it.
    if (!id) return to - from >= 16 && loose.push({ from, to });
    const provider = PROVIDERS.get(id);
    const field = waysIn(provider).flatMap((w) => w.fields).find((f) => starts(f, value)) ?? provider.credential.fields.find((f) => f.secret !== false) ?? provider.credential.fields[0];
    return put(provider, '', { field: field.name, from, to });
  };

  const trimmed = all.trim();
  if (trimmed.startsWith('{')) token(all.indexOf(trimmed), all.indexOf(trimmed) + trimmed.length);
  else {
    for (const line of all.matchAll(/[^\r\n]+/g)) {
      const set = /^\s*(?:export\s+|set\s+|\$env:)?([A-Za-z_]\w*)\s*=\s*/.exec(line[0]);
      if (/^\s*#/.test(line[0])) continue;
      if (set) {
        const written = line[0].slice(set[0].length).trimEnd().replace(/;$/, '').trimEnd();
        const quoted = written.length > 1 && /^["']/.test(written) && written.at(-1) === written[0];
        const value = quoted ? written.slice(1, -1) : written;
        if (!value) continue;
        const [name, ref = ''] = set[1].split('__');
        const from = line.index + set[0].length + Number(quoted);
        const place = { from, to: from + value.length };
        const known = variables.filter(([v]) => v === name.toUpperCase());
        for (const [, { provider, ...what }] of known) put(provider, ref, { ...what, ...place });
        if (!known.length) token(place.from, place.to);
        continue;
      }
      for (const word of line[0].matchAll(/[^\s"',;]+/g)) token(line.index + word.index, line.index + word.index + word[0].length);
    }
  }

  const found = [...groups.values()].map(({ provider, ref, parts }) => {
    const has = (way) => way.fields.filter((f) => parts.some((p) => p.field === f.name));
    const ways = waysIn(provider).map((way) => ({ way, missing: way.fields.length - has(way).length, known: has(way).length }));
    const { way } = ways.sort((a, b) => b.known - a.known || a.missing - b.missing)[0];
    const kept = parts.filter((p) => p.option || way.fields.some((f) => f.name === p.field));
    const missing = way.fields.filter((f) => !kept.some((p) => p.field === f.name));
    // The secret half of a pair often has no shape of its own. When one thing is missing and one
    // thing is left over, they belong together.
    if (groups.size === 1 && missing.length === 1 && loose.length === 1) kept.push({ field: missing.pop().name, ...loose.pop() });
    const values = Object.fromEntries(kept.filter((p) => p.field).map((p) => [p.field, all.slice(p.from, p.to)]));
    return {
      provider: provider.id, name: provider.name, type: way.type, ref, older: kept.some((p) => p.older), missing: missing.map((f) => f.name),
      problem: missing.length ? null : way.problem?.(values) ?? null, parts: kept.map(({ older, ...p }) => p),
    };
  }).filter((f) => f.parts.some((p) => p.field));
  return { found, unknown: loose.length };
}

/**
 * Which provider a pasted key belongs to, from its shape. Returns the provider id, or null when
 * nothing (or more than one) matches: guessing would send a key to the wrong company.
 */
export function detectProvider(text) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  const hits = ALL.filter((p) => p.credential.looksLike?.(value));
  return hits.length === 1 ? hits[0].id : null;
}
