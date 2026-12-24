// DeepSeek: a balance, and nothing else. Spend is worked out from how the balance moves.

import { defineProvider } from './contract.mjs';

const BALANCE = 'https://api.deepseek.com/user/balance';

const read = ({ http, credentials }) => http.json(BALANCE, {
  headers: { authorization: `Bearer ${credentials.key}` },
  label: 'DeepSeek balance',
});

export default defineProvider({
  id: 'deepseek',
  name: 'DeepSeek',
  category: 'ai',
  billing: 'prepaid',
  verified: 'live',
  hosts: ['api.deepseek.com'],
  credential: {
    type: 'API key',
    fields: [{ name: 'key', label: 'API key', env: 'DEEPSEEK_API_KEY', placeholder: 'sk-…' }],
    create: 'https://platform.deepseek.com/api_keys',
    revoke: 'https://platform.deepseek.com/api_keys',
    steps: [
      'Create a project with a monthly spending limit, so this key can never spend more than that.',
      'Create an API key in that project and paste it here.',
    ],
    needs: [{ permission: 'Any API key', why: 'DeepSeek has no read-only or billing-only keys.' }],
    reads: ['Paid and granted balance'],
    power: 'full',
    warning: 'This is a normal DeepSeek key. Anyone who has it can run models and spend your balance.',
    looksLike: (text) => /^sk-[0-9a-f]{32}$/.test(text),
  },
  can: { spend: 'estimated', splitBy: [], balance: true, quota: false, historyDays: 0, identity: false },
  limits: [
    'DeepSeek has no usage or cost API. Spend is measured from balance changes, so it starts with your first sync.',
    'Spend during an interval with a top-up is unknown unless you enter the top-up.',
    'A grant that expires looks the same as a grant being used, and a refund of your balance looks like spend. Enter them on the account page.',
    'DeepSeek does not say which account a key belongs to, so CostWire asks when a key changes.',
  ],
  checkedOn: '2026-12-22',
  docs: [
    'https://api-docs.deepseek.com/api/get-user-balance/',
    'https://api-docs.deepseek.com/quick_start/pricing/',
    'https://static.deepseek.com/faq/index.html?lang=en',
  ],

  async check(ctx) {
    await read(ctx);
    return { identity: null };
  },

  async sync(ctx) {
    const json = await read(ctx);
    const infos = Array.isArray(json?.balance_infos) ? json.balance_infos : [];
    const readings = infos.map((b) => ({
      unit: b?.currency,
      amount: b?.total_balance,
      label: 'Balance',
      parts: b?.granted_balance != null && b?.topped_up_balance != null
        ? { granted: b.granted_balance, toppedUp: b.topped_up_balance }
        : undefined,
    }));
    return {
      readings, // one per wallet; an empty one that was never used is ignored when saved
      spendFromBalance: true,
      gaps: readings.length ? [] : [{ what: 'balance', why: 'DeepSeek answered without a balance.' }],
    };
  },
});
