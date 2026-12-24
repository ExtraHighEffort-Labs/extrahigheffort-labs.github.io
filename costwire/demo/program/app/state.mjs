// What the frame around every page needs: is there anything to show yet, is something being read
// right now, what has to be said once, and how this CostWire is set up.

import { statSync } from '../../node/fs.js';
import { dayOf } from '../engine/days.mjs';
import { PROVIDERS } from '../providers/index.mjs';
import { envName } from '../secrets/index.mjs';
import { isDamage, unlessDamaged } from '../store/db.mjs';
import { longDay } from './query.mjs';
import { openAlerts } from './alerts.mjs';
import { listBackups } from './backups.mjs';
import { UserError } from './errors.mjs';
import { isInProgram, openNames, userDataDir } from './paths.mjs';
import { hasRevenue } from './revenue.mjs';
import { readSettings } from './settings.mjs';
import { VERSION } from './version.mjs';

const AND = new Intl.ListFormat('en', { type: 'conjunction' });
/** '1 charge', '2,400 charges'. */
export const some = (n, one, more = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;

/** What is being read at this moment, account by account. */
export function syncState(app) {
  const { store } = app;
  const { minutes, fixedByEnvironment } = readSettings(app).sync;
  const automatic = minutes > 0 && !app.demo && !app.readOnly;
  const now = app.now().getTime();
  const last = Date.parse(store.meta('auto_sync_at')); // one that is still to come does not count (see server/schedule.mjs)
  return {
    running: app.runs.size > 0,
    runs: [...app.runs].map((r) => ({ trigger: r.trigger, startedAt: r.startedAt, all: r.all, accounts: [...r.accounts.values()] })),
    lastGoodAt: store.get('SELECT MAX(last_good_at) AS at FROM account_sync').at,
    failing: store.get("SELECT COUNT(*) AS n FROM account_sync s JOIN accounts a ON a.id = s.account_id WHERE a.status = 'active' AND s.error IS NOT NULL").n,
    automatic, minutes, fixedByEnvironment,
    nextAt: automatic ? new Date(last <= now ? Math.max(now, last + minutes * 60_000) : now).toISOString() : null,
  };
}

/** What a wrong clock means. The charges are on the right day even so: they have the time of the provider. */
export function wrongClock({ clockOff }) {
  const minutes = Math.round(Math.abs(clockOff) / 60_000);
  const much = minutes < 100 ? some(minutes, 'minute') : minutes < 48 * 60 ? some(Math.round(minutes / 60), 'hour') : some(Math.round(minutes / 1440), 'day');
  return `The clock of this computer is ${much} ${clockOff < 0 ? 'ahead' : 'behind'}, compared with that of the last provider. Set it right. Until then, “today” and “this month” can be the wrong ones here.`;
}

/** What happens next when files of 0.1.0 could not be brought over, and how to go on without them. */
export const tryAgain = ({ held }) => [
  'CostWire tries again the next time it starts.',
  ...(held.length ? [`Until then ${AND.format(held)} ${held.length === 1 ? 'is' : 'are'} not used.`] : []),
  'Do not connect an account before that: once there is one, the old data stays out.',
  'To go on without it, move costs.json somewhere else and start CostWire again.',
].join(' ');

/**
 * Things to say once that are about CostWire itself, not about money. Money has alerts.
 * `id` is what dismissing one refers to; one without can only be solved.
 */
async function notices(app, [newest]) {
  if (app.readOnly) return []; // whoever looks at a copy can do nothing about them
  const { store } = app;
  const toBackups = { text: 'Show the backups', go: 'settings/data' };
  if (app.damaged) {
    return [{
      id: null, kind: 'damaged', tone: 'warning', title: 'The data file is damaged',
      text: 'Part of it cannot be read any more, so amounts and pages can be missing. Go back to a backup. What is there now is kept.', action: toBackups,
    }];
  }
  const gone = new Set(store.setting('dismissed_notices', []));
  const out = [];
  if (app.clockOff) out.push({ id: null, kind: 'clock', tone: 'warning', title: 'The clock of this computer is wrong', text: wrongClock(app), action: null });
  if (newest && !store.get('SELECT 1 AS yes FROM accounts UNION ALL SELECT 1 FROM projects UNION ALL SELECT 1 FROM expenses UNION ALL SELECT 1 FROM revenue')) {
    out.push({
      id: `backups:${newest.name}`, kind: 'backups', tone: 'info', title: 'There is nothing here, but there are backups',
      text: `The newest one is from ${longDay(newest.at.slice(0, 10))}. If your data should be here, go back to it.`, action: toBackups,
    });
  }
  const legacy = store.get("SELECT id, at, detail FROM imports WHERE kind = 'legacy' ORDER BY id DESC LIMIT 1");
  if (legacy) {
    const report = JSON.parse(legacy.detail);
    const parts = [[report.lines, 'charge'], [report.accounts.length, 'account'], [report.projects, 'project']].filter(([n]) => n).map(([n, what]) => some(n, what));
    out.push({
      id: `legacy:${legacy.id}`, kind: 'legacy', tone: report.rejectedCount || report.problems.length ? 'warning' : 'info', title: 'Your data from CostWire 0.1.0 is here',
      text: [
        `${AND.format(parts)} ${parts.length === 1 && /^1 /.test(parts[0]) ? 'was' : 'were'} brought over. The old files were not changed.`,
        ...(report.rejectedCount ? [`${some(report.rejectedCount, 'line')} could not be read and ${report.rejectedCount === 1 ? 'was' : 'were'} left out.`] : []), ...report.problems,
      ].join(' '),
      report, action: null,
    });
  }
  const start = app.startup?.legacy;
  if (start && start.state !== 'imported') {
    out.push({ id: null, kind: 'legacy_problem', tone: 'warning', title: 'The data from CostWire 0.1.0 could not be brought over', text: `${start.problems.join(' ')} ${tryAgain(app.startup)}`, action: null });
  }
  const names = app.demo ? [] : openNames(app.env);
  if (names.length) {
    out.push({
      id: `open:${names.join()}`, kind: 'open', tone: 'warning', title: 'There is no access token',
      text: `Whoever can open ${names.join(' or ')} can see and change everything here. Set COSTWIRE_ACCESS_TOKEN and start CostWire again, unless your proxy already asks people to sign in.`, action: null,
    });
  }
  for (const w of app.startup?.environment ?? []) {
    out.push({ id: null, kind: 'environment', tone: 'warning', title: `${w.name} needs one more setting`, text: `${w.key} is set, but ${w.needs ?? 'a setting'} is not. ${w.message}`, action: { text: `Connect ${w.name}`, go: `accounts/connect/${w.provider}` } });
  }
  const fromEnv = store.all("SELECT a.provider, c.ref FROM credentials c JOIN accounts a ON a.id = c.account_id WHERE c.store = 'env' AND c.retired_at IS NULL AND a.status = 'active'");
  for (const { provider: id, ref } of fromEnv) {
    const provider = PROVIDERS.get(id);
    const used = provider && app.secrets.inEnvironment(provider).find((c) => c.ref === ref);
    if (!used?.older) continue;
    const better = provider.credential.fields.map((f) => envName(f, ref));
    out.push({
      id: `older-name:${id}:${ref}`, kind: 'older_name', tone: 'info', title: `${provider.name} is read with the key in ${AND.format(used.names)}`,
      text: `Other programs use that variable too, so it often holds a key that can do much more than read. CostWire needs one that can only read. Make it, and set it as ${AND.format(better)}.`,
      action: { text: 'How to make one', go: `accounts/connect/${id}` },
    });
  }
  const { plain, old } = store.get("SELECT COUNT(*) AS plain, COUNT(CASE WHEN ref LIKE 'legacy:%' THEN 1 END) AS old FROM credentials WHERE store = 'file' AND retired_at IS NULL");
  if (plain && !app.demo) {
    const { stores, default: best } = await app.secrets.describe();
    if (best) {
      out.push({
        id: 'plain-keys', kind: 'plain_keys', tone: 'warning', title: `${some(plain, 'key is', 'keys are')} kept in a plain text file`,
        text: `Anyone who can read your files can read ${plain === 1 ? 'it' : 'them'}. ${stores.find((s) => s.id === best).name} can keep ${plain === 1 ? 'it' : 'them'} encrypted instead.${old ? ` ${plain === 1 ? 'It is' : old === plain ? 'They are' : 'Those from 0.1.0 are'} deleted from keys.json then, so CostWire 0.1.0 could not use ${old === 1 ? 'it' : 'them'} any more.` : ''}`, action: { text: plain === 1 ? 'Encrypt it' : 'Encrypt them', do: 'protect_keys' },
      });
    }
  }
  const loose = app.demo ? [] : store.all('SELECT store, spare, COUNT(*) AS n, MAX(since) AS since FROM loose_keys GROUP BY store, spare');
  for (const { store: place, spare, n, since } of loose) {
    const [it, is, its] = n === 1 ? ['it', 'is', 'Its account was'] : ['them', 'are', 'Their accounts were'];
    const where = app.secrets.place(place);
    out.push(spare
      ? { id: `spare-keys:${place}:${since}`, kind: 'spare_keys', tone: 'info', title: `${some(n, 'key belongs', 'keys belong')} to no account`, text: `${its} connected after the backup you went back to was made. ${n === 1 ? 'It' : 'They'} ${is} in ${where}. Keep ${it} if you may want to undo that.`, action: { text: `Delete ${it}`, do: 'delete_spare_keys' } }
      : { id: null, kind: 'loose_keys', tone: 'warning', title: `${some(n, 'key')} could not be deleted`, text: `No account needs ${it} any more, but ${n === 1 ? 'it' : 'they'} ${is} still in ${where}. CostWire tries again by itself.`, action: { text: 'Try again now', do: 'delete_keys' } });
  }
  return out.filter((n) => !n.id || !gone.has(n.id));
}

export function dismissNotice(app, id) {
  if (!id || String(id).length > 100) throw new UserError('Choose a notice to hide.');
  app.store.write(() => app.store.setSetting('dismissed_notices', [...new Set([...app.store.setting('dismissed_notices', []), String(id)])].slice(-100)));
}

/** What the database takes up. What is new is kept in a second file for a while. */
export const sizeOf = (file) => (file === ':memory:' ? 0 : [file, `${file}-wal`].reduce((sum, f) => sum + (statSync(f, { throwIfNoEntry: false })?.size ?? 0), 0));

export async function state(app) {
  const { store } = app;
  // Every page needs this, also the one where a backup takes the place of damaged data.
  const look = (read, other) => unlessDamaged(read, () => {
    app.damaged = true;
    return other;
  });
  const count = (sql) => look(() => store.get(sql).n, 0);
  const settings = look(() => readSettings(app), readSettings({ env: app.env, store: { setting: (name, fallback = null) => fallback } }));
  const now = app.now();
  const counts = {
    accounts: count("SELECT COUNT(*) AS n FROM accounts WHERE status <> 'archived'"), connected: count("SELECT COUNT(*) AS n FROM accounts WHERE status IN ('active', 'paused')"),
    projects: count("SELECT COUNT(*) AS n FROM projects WHERE status = 'active' AND merged_into IS NULL"), expenses: count('SELECT COUNT(*) AS n FROM expenses'),
    budgets: count("SELECT COUNT(*) AS n FROM budgets WHERE status = 'active'"),
  };
  const charges = look(() => Boolean(store.get('SELECT 1 AS yes FROM entries LIMIT 1')), true);
  const revenue = look(() => hasRevenue(store), false);
  const alerts = look(() => openAlerts(app), []);
  const hidden = look(() => store.setting('dismissed_notices', []), []);
  const sync = look(() => syncState(app), { running: false, runs: [], lastGoodAt: null, failing: 0, automatic: false, ...settings.sync, nextAt: null });
  const own = !app.demo && !app.readOnly;
  const backups = own ? listBackups(app) : [];
  return {
    version: VERSION, demo: app.demo, readOnly: app.readOnly, now: now.toISOString(), today: dayOf(now), revision: look(() => store.revision, '0'),
    empty: !charges && !revenue && !counts.accounts && !counts.expenses,
    setup: { account: counts.accounts > 0, read: charges, cost: counts.expenses > 0, project: counts.projects > 0, budget: counts.budgets > 0, hidden: hidden.includes('setup') },
    counts, showRevenue: settings.revenue === 'on' || (settings.revenue === 'auto' && revenue),
    alerts: { critical: alerts.filter((a) => a.severity === 'critical').length, warning: alerts.filter((a) => a.severity === 'warning').length, info: alerts.filter((a) => a.severity === 'info').length },
    sync, settings,
    notices: await notices(app, backups).catch((err) => {
      if (!isDamage(err)) throw err;
      app.damaged = true;
      return notices(app, backups);
    }),
    // Where things are kept is nobody's business in a demo that others can see.
    data: own && app.dataDir ? { folder: app.dataDir, moveTo: isInProgram(app.dataDir) ? userDataDir(app.env) : null, bytes: sizeOf(app.file), backups: backups.length, lastBackup: backups[0]?.at ?? null } : null,
  };
}
