// What the demo is about: a small studio with four products, two hobbies, and an account at
// every kind of provider CostWire knows. All of it is made up. Nobody was ever billed any of
// this, and the amounts say nothing about what these providers charge.
//
// Days are counted back from the day the demo is opened, so it tells the same story on any day:
// a balance that is about to run out, a budget that will not hold, one very expensive day, a key
// that stopped working, and spend that belongs to nobody yet.

/** How a week goes, from Sunday to Saturday. 1 is an average day. */
const WORK = [0.55, 1.15, 1.2, 1.2, 1.15, 1.1, 0.65];
const HOME = [1.6, 0.65, 0.65, 0.7, 0.75, 1, 1.65];
const EVEN = [1, 1, 1, 1, 1, 1, 1];

/**
 * One kind of charge.
 *
 * @param {string|null} source  a key of the account's `sources`; null when the provider does not say
 * @param {string} item
 * @param {number} perDay       what it costs on an average day now
 * @param {number[]} week
 * @param {object} [more]
 * @param {number} [more.from]     days ago it began
 * @param {number} [more.until]    days ago it ended
 * @param {number} [more.on]       charged once a month on this day, instead of every day
 * @param {string} [more.kind]
 * @param {{ day: number, amount: number }} [more.once]  what one day came to, whatever is usual
 * @param {{ day: number, seen: number, amount: number }} [more.late]  a charge that turned up days later
 * @param {[number, string]} [more.at]     what a million of it cost, and what is counted, where the provider says how much was used
 */
const line = (source, item, perDay, week, more = {}) => ({ source, item, perDay, week, ...more });

export const ACCOUNTS = [
  {
    key: 'openai', provider: 'openai', name: 'OpenAI Studio', identity: 'org-demo-studio', label: 'Studio', since: 400,
    sources: {
      inkwren: ['project', 'proj_demo_inkwren', 'Inkwren'],
      clayframe: ['project', 'proj_demo_clayframe', 'Clayframe'],
      quiz: ['project', 'proj_demo_quiz', 'Winter quiz'],
      first: ['project', 'proj_demo_default', 'Default project'],
    },
    lines: [
      line('inkwren', 'gpt-transcribe, input_tokens', 2.3, WORK, { at: [2.5, 'tokens'] }),
      line('inkwren', 'gpt-transcribe, output_tokens', 0.6, WORK, { at: [10, 'tokens'] }),
      line('inkwren', 'gpt-5.5, input_tokens', 1.9, WORK, { until: 93, at: [2, 'tokens'] }),
      line('inkwren', 'gpt-5.5, output_tokens', 2.8, WORK, { until: 93, at: [12, 'tokens'] }),
      line('inkwren', 'gpt-6.3-astra, input_tokens', 1.5, WORK, { from: 92, at: [2, 'tokens'] }),
      line('inkwren', 'gpt-6.3-astra, output_tokens', 2.4, WORK, { from: 92, at: [12, 'tokens'] }),
      line('clayframe', 'gpt-image-1, output_tokens', 2.7, WORK, { from: 330, until: 211, at: [40, 'tokens'] }),
      line('clayframe', 'gpt-image-2, input_tokens', 0.6, WORK, { from: 210, once: { day: 3, amount: 5.4 }, at: [8, 'tokens'] }),
      line('clayframe', 'gpt-image-2, output_tokens', 3.3, WORK, { from: 210, once: { day: 3, amount: 57.8 }, at: [30, 'tokens'] }),
      line('quiz', 'gpt-5-mini, output_tokens', 1.6, HOME, { from: 385, until: 341, at: [2, 'tokens'] }),
      line('first', 'gpt-6-luna, input_tokens', 0.3, HOME, { from: 140, at: [0.5, 'tokens'] }),
      line('first', 'gpt-6-luna, output_tokens', 0.42, HOME, { from: 140, at: [3, 'tokens'] }),
    ],
    limit: { id: 'spend_limit', label: 'Monthly spend limit', limit: 600, unit: 'USD', period: 'month', spend: true, after: 'stops' },
  },
  {
    key: 'personal', provider: 'openai', name: 'OpenAI Personal', identity: 'org-demo-personal', label: 'Personal', since: 250,
    sources: { recipes: ['project', 'proj_demo_recipes', 'Recipe box'] },
    lines: [
      line('recipes', 'gpt-6-luna, input_tokens', 0.07, HOME, { at: [0.5, 'tokens'] }),
      line('recipes', 'gpt-6-luna, output_tokens', 0.14, HOME, { at: [3, 'tokens'] }),
    ],
  },
  {
    key: 'claude', provider: 'anthropic', name: 'Claude', identity: 'org-demo-claude', label: 'Studio', since: 300,
    sources: {
      live: ['api_key', 'apikey_demo_live', 'inkwren-production'],
      staging: ['api_key', 'apikey_demo_staging', 'inkwren-staging'],
    },
    lines: [
      line('live', 'claude-opus-5-5, input', 1.6, WORK, { until: 63 }),
      line('live', 'claude-opus-5-5, output', 2.9, WORK, { until: 63 }),
      line('live', 'claude-opus-5-6, input', 1.4, WORK, { from: 62 }),
      line('live', 'claude-opus-5-6, output', 2.6, WORK, { from: 62 }),
      line('live', 'claude-opus-5-6, cache reads', 0.4, WORK, { from: 62 }),
      line('staging', 'claude-haiku-5-5, input', 0.28, WORK, { from: 120 }),
      line('staging', 'claude-haiku-5-5, output', 0.4, WORK, { from: 120 }),
    ],
  },
  {
    // DeepSeek only says how much is left, so what it cost is measured from that.
    key: 'deepseek', provider: 'deepseek', name: 'DeepSeek', since: 150,
    sources: {},
    lines: [line(null, 'Usage', 1.6, WORK)],
    // The top-up before the last one was never entered.
    balance: { left: 2.35, label: 'Balance', measured: true, topUp: 45, last: 31, forgotten: 2 },
  },
  {
    key: 'openrouter', provider: 'openrouter', name: 'OpenRouter', identity: 'user_demo', label: 'Studio', since: 180,
    sources: {
      live: ['api_key', 'name:kitebook-prod', 'kitebook-prod'],
      dev: ['api_key', 'name:kitebook-dev', 'kitebook-dev'],
      scratch: ['api_key', 'name:scratch', 'scratch'],
    },
    lines: [
      line('live', 'anthropic/claude-sonnet-5', 0.95, HOME),
      line('live', 'openai/gpt-5.6-luna', 0.3, HOME),
      line('dev', 'openai/gpt-5.6-luna', 0.22, WORK, { from: 70 }),
      line('scratch', 'anthropic/claude-sonnet-5', 0.18, HOME, { from: 45 }),
    ],
    // Nearly empty nine days ago, topped up the day after.
    balance: { left: 28.9, label: 'Credits', topUp: 40, last: 8 },
  },
  {
    key: 'elevenlabs', provider: 'elevenlabs', name: 'ElevenLabs', identity: 'ws_demo', label: 'Studio', since: 260, unit: 'credits',
    sources: { voice: ['api_key', 'key_demo_voice', 'inkwren-voice'] },
    lines: [line('voice', 'Text to Speech', 3700, WORK)],
    // The plan began 21 days ago and starts again in 9. By now 83% of it is used.
    allowance: { id: 'credits', label: 'Credits', limit: 100_000, used: 83_000, period: 'billing period', began: 21, endsIn: 9, after: 'stops' },
  },
  {
    key: 'twilio', provider: 'twilio', name: 'Twilio', identity: 'AC_demo', since: 400,
    sources: { kitebook: ['subaccount', 'AC_demo_kitebook', 'Kitebook'] },
    lines: [
      line('kitebook', 'Texting · messages', 1.3, HOME),
      line('kitebook', 'Texting · carrier fees', 0.5, HOME, { late: { day: 12, seen: 5, amount: 2.91 } }),
      line('kitebook', 'Calls · minutes', 0.16, WORK),
      line('kitebook', 'Phone numbers', 3.45, EVEN, { on: 4 }),
    ],
    balance: { left: 41.6, label: 'Balance', after: 'stops', topUp: 50, floor: 17 },
  },
  {
    key: 'resend', provider: 'resend', name: 'Resend', since: 230, unit: 'emails',
    sources: { kitebook: ['domain', 'dom_demo_kitebook', 'kitebook.example'], inkwren: ['domain', 'dom_demo_inkwren', 'inkwren.example'] },
    lines: [line('kitebook', 'Emails sent', 760, HOME), line('inkwren', 'Emails sent', 210, WORK)],
    limit: { id: 'monthly', label: 'Emails this month', limit: 50_000, unit: 'emails', period: 'month' },
  },
  {
    key: 'vercel', provider: 'vercel', name: 'Vercel', identity: 'team_demo', label: 'Studio', since: 350,
    sources: {
      kitebook: ['project', 'prj_demo_kitebook', 'kitebook-web'],
      inkwren: ['project', 'prj_demo_inkwren', 'inkwren-site'],
      clayframe: ['project', 'prj_demo_clayframe', 'clayframe-site'],
    },
    lines: [
      line(null, 'Seats', 20, EVEN, { on: 9, kind: 'fee' }),
      line('kitebook', 'Fluid Active CPU', 0.42, HOME),
      line('kitebook', 'Fast Data Transfer', 0.2, HOME),
      line('inkwren', 'Fluid Active CPU', 0.26, WORK),
      line('clayframe', 'Image Optimization', 0.3, WORK, { from: 330 }),
      line('clayframe', 'Fast Data Transfer', 0.16, WORK, { from: 330 }),
    ],
  },
  {
    key: 'digitalocean', provider: 'digitalocean', name: 'DigitalOcean', identity: 'team_demo_do', label: 'Studio', since: 400,
    sources: { shared: ['project', 'do_demo_shared', 'Shared services', 'production'], mossgrid: ['project', 'do_demo_mossgrid', 'Mossgrid', 'production'] },
    lines: [line('shared', 'All products', 1.35, EVEN, { calm: true }), line('mossgrid', 'All products', 0.62, EVEN, { from: 150, calm: true })],
  },
  {
    key: 'vast', provider: 'vast', name: 'Vast.ai', identity: '100200', since: 120,
    sources: { worker: ['instance', '3141592', 'cutout-worker'], training: ['instance', '2718281', 'training-box'] },
    lines: [
      line('worker', 'GPU', 1.22, EVEN, { from: 97, calm: true }),
      line('worker', 'Storage', 0.12, EVEN, { from: 97, calm: true }),
      line('training', 'GPU', 4.4, WORK, { from: 118, until: 96 }),
      line('training', 'Storage', 0.41, EVEN, { from: 118, calm: true }),
    ],
    balance: { left: 23.4, label: 'Credit', topUp: 50, floor: 15 },
    // Its GPU was let go weeks ago. The disk was not.
    resources: [
      { id: '3141592', name: 'cutout-worker', kind: 'GPU instance', state: 'running', perHour: '0.0558', unit: 'USD', source: { kind: 'instance', id: '3141592' } },
      { id: '2718281', name: 'training-box', kind: 'GPU instance', state: 'stopped', perHour: '0.0171', unit: 'USD', source: { kind: 'instance', id: '2718281' } },
    ],
  },
  {
    key: 'aws', provider: 'aws', name: 'AWS', identity: '111122223333', label: 'Studio', since: 400,
    sources: { studio: ['account', '111122223333', 'Studio'] },
    lines: [
      line('studio', 'Amazon Simple Storage Service', 0.52, EVEN, { calm: true }),
      line('studio', 'Amazon CloudFront', 0.34, WORK),
      line('studio', 'Amazon Route 53', 1, EVEN, { on: 1 }),
    ],
    refused: { since: 4, kind: 'auth', message: 'AWS does not accept this key. Check that both values belong to the same key, that the key is still active, and that the clock on this computer is right.' },
  },
  {
    key: 'stripe', provider: 'stripe', name: 'Stripe', identity: 'acct_demo', label: 'Inkwren', since: 330,
    sources: {},
    lines: [],
    // Subscriptions, what card payments cost, and now and then someone gets their money back.
    income: { perDay: 52, week: WORK, growth: 1.08, fee: 0.041, refund: 29, refundEvery: 13 },
  },
  {
    key: 'fal', provider: 'fal', name: 'fal', identity: 'demo-studio', label: 'demo-studio', since: 330, until: 98,
    sources: { clayframe: ['api_key', 'key_demo_clayframe', 'clayframe'] },
    lines: [line('clayframe', 'fal-ai/birefnet', 1.2, WORK, { until: 98 })],
  },
];

/** `shares`, in projects below: whose a source or a whole account is. What is missing here is left for the visitor. */
export const PROJECTS = [
  { key: 'inkwren', name: 'Inkwren', description: 'Turns voice notes into articles.', color: 'indigo', icon: 'pen', since: 400 },
  { key: 'kitebook', name: 'Kitebook', description: 'Booking pages and text reminders for kite schools.', color: 'teal', icon: 'phone', since: 400 },
  { key: 'clayframe', name: 'Clayframe', description: 'Product photos for people who make pottery.', color: 'orange', icon: 'camera', since: 330 },
  { key: 'mossgrid', name: 'Mossgrid', description: 'Watering plans for shared gardens.', color: 'green', icon: 'leaf', since: 150 },
  { key: 'recipes', name: 'Recipe box', description: 'Family recipes, searchable. For fun.', color: 'red', icon: 'book', since: 250 },
  { key: 'homelab', name: 'Home lab', description: 'A small server and everything on it. For fun.', color: 'gray', icon: 'server', since: 395 },
  { key: 'quiz', name: 'Winter quiz', description: 'A party game for one evening.', color: 'pink', icon: 'game', since: 385, archived: true },
];

/** [account, source or null for the whole account, projects]. */
export const OWNERS = [
  ['openai', 'inkwren', [['inkwren', 'production']]],
  ['openai', 'clayframe', [['clayframe', 'production']]],
  ['openai', 'quiz', [['quiz']]],
  ['claude', 'live', [['inkwren', 'production']]],
  ['deepseek', null, [['mossgrid']]],
  ['openrouter', 'live', [['kitebook', 'production']]],
  ['elevenlabs', 'voice', [['inkwren', 'production']]],
  ['twilio', 'kitebook', [['kitebook', 'production']]],
  ['resend', 'kitebook', [['kitebook']]],
  ['resend', 'inkwren', [['inkwren']]],
  ['vercel', 'kitebook', [['kitebook', 'production']]],
  ['vercel', 'inkwren', [['inkwren', 'production']]],
  ['vercel', 'clayframe', [['clayframe', 'production']]],
  ['digitalocean', 'shared', [['kitebook', 'production', '70'], ['mossgrid', 'production', '30']]],
  ['digitalocean', 'mossgrid', [['mossgrid', 'production']]],
  ['vast', 'worker', [['clayframe', 'production']]],
  ['vast', 'training', [['clayframe', 'development']]],
  ['aws', null, [['clayframe', 'production']]],
  ['stripe', null, [['inkwren']]],
  ['fal', 'clayframe', [['clayframe', 'production']]],
];
/** A source that is called like its project, so nobody had to say anything. */
export const MATCHED = ['personal', 'recipes'];

/** Fixed costs. `began` and `renewsIn` are in days, seen from the day the demo is opened. */
export const EXPENSES = [
  { name: 'Email and calendar', category: 'email', amount: '18', currency: 'USD', period: 'month', began: 390, shares: ['inkwren', 'kitebook', 'clayframe'] },
  { name: 'Design tool', category: 'software', amount: '30', currency: 'EUR', period: 'month', began: 300, note: 'Two seats.' },
  { name: 'Home server', category: 'server', amount: '5.90', currency: 'EUR', period: 'month', began: 395, shares: ['homelab'], later: { day: 100, amount: '6.90' } },
  { name: 'Backup storage', category: 'storage', amount: '3.49', currency: 'EUR', period: 'month', began: 280, shares: ['homelab'] },
  { name: 'inkwren.example', category: 'domain', amount: '14', currency: 'USD', period: 'year', renewsIn: 10, shares: ['inkwren'] },
  { name: 'kitebook.example', category: 'domain', amount: '11.40', currency: 'GBP', period: 'year', renewsIn: 131, shares: ['kitebook'] },
  { name: 'App store membership', category: 'software', amount: '99', currency: 'USD', period: 'year', renewsIn: 152, shares: ['kitebook'] },
  { name: 'Error tracking', category: 'monitoring', amount: '26', currency: 'USD', period: 'month', began: 8, trialEndsIn: 6, shares: ['inkwren'], note: 'Trial. Decide before it ends.' },
  { name: 'Stock photos', category: 'software', amount: '29', currency: 'USD', period: 'month', began: 270, paused: 64, shares: ['clayframe'] },
  { name: 'Camera and lens', category: 'purchase', amount: '429', currency: 'USD', began: 104, shares: ['clayframe'] },
];

export const REVENUE = [
  { name: 'Kitebook retainer', amount: '650', currency: 'EUR', period: 'month', began: 200, project: 'kitebook' },
  { name: 'Clayframe pilot, first part', amount: '600', currency: 'USD', began: 76, project: 'clayframe' },
  { name: 'Clayframe pilot, second part', amount: '900', currency: 'USD', began: 12, project: 'clayframe' },
];

export const CREDITS = [{ name: 'Monthly Claude credit', account: 'claude', amount: '100', unit: 'USD', period: 'month', began: 300, note: 'A promotion. Claude does not show it on the bill.' }];

export const BUDGETS = [
  { name: 'Everything', scope: 'all', amount: '1200', currency: 'USD', began: 200 },
  { name: 'Inkwren', scope: 'project', target: 'inkwren', amount: '280', currency: 'USD', began: 200 },
  { name: 'Clayframe', scope: 'project', target: 'clayframe', amount: '500', currency: 'USD', began: 200 },
  { name: 'GPU rental', scope: 'account', target: 'vast', amount: '20', currency: 'USD', period: 'week', began: 90 },
];

/** Rates for anyone who tries another reporting currency. Rounded and made up, one per quarter. */
export const RATES = [
  { day: 400, USD: '1.15', GBP: '0.87' }, { day: 300, USD: '1.17', GBP: '0.86' }, { day: 200, USD: '1.14', GBP: '0.85' }, { day: 100, USD: '1.16', GBP: '0.86' }, { day: 10, USD: '1.17', GBP: '0.87' },
];
