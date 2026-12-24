// The database, one migration at a time. Each entry takes the file from version n-1 to n and
// runs in its own transaction, so an interrupted upgrade leaves the previous version intact.
// Never edit a migration that has shipped: add another one.
//
// Amounts are INTEGER billionths of their unit (see engine/money.mjs). Days are 'YYYY-MM-DD'
// provider billing days. Moments are ISO text in UTC. No table holds a credential.

/** Marks a file as CostWire's own ("COST"), so any other database is told apart from a backup. */
export const APPLICATION_ID = 0x434f5354;

export const MIGRATIONS = [
  {
    name: 'accounts, ledger, projects, budgets, expenses, revenue, alerts',
    sql: `
PRAGMA application_id = ${APPLICATION_ID};
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;

-- A billing account at a provider. The provider's own id for it is \`identity\`; when the
-- provider has none, \`identity_state\` stays 'unknown' until the user confirms it.
-- \`low_balance\` is billionths as text, so a whole row can be read without losing digits.
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  identity TEXT,
  identity_label TEXT,
  identity_state TEXT NOT NULL DEFAULT 'unknown' CHECK (identity_state IN ('verified', 'confirmed', 'unknown')),
  environment TEXT CHECK (environment IN ('production', 'staging', 'development')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'disconnected', 'archived', 'file')), -- file: no key, its charges come from files
  config TEXT NOT NULL DEFAULT '{}',
  low_balance TEXT,
  replaces INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX accounts_identity ON accounts(provider, identity) WHERE identity IS NOT NULL;

-- Which credential an account uses, never the credential itself. \`fingerprint\` is a keyed hash
-- that recognizes the same key again; \`hint\` is its last four characters.
CREATE TABLE credentials (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  store TEXT NOT NULL CHECK (store IN ('env', 'windows', 'keychain', 'secret-service', 'file', 'demo')),
  ref TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '',
  hint TEXT NOT NULL DEFAULT '',
  added_at TEXT NOT NULL,
  retired_at TEXT,
  retired_reason TEXT
) STRICT;
CREATE UNIQUE INDEX credentials_current ON credentials(account_id) WHERE retired_at IS NULL;

-- Keys no account needs any more that may still be where they were kept (see app/keys.mjs). One
-- with \`spare\` belongs to nobody since a backup was put back, and stays until somebody says so.
CREATE TABLE loose_keys (
  store TEXT NOT NULL,
  ref TEXT NOT NULL,
  since TEXT NOT NULL,
  spare INTEGER NOT NULL DEFAULT 0 CHECK (spare IN (0, 1)),
  PRIMARY KEY (store, ref)
) STRICT, WITHOUT ROWID;

CREATE TABLE account_sync (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  last_attempt_at TEXT,
  last_good_at TEXT,
  error TEXT,
  error_kind TEXT,
  retry_after TEXT,
  history_from TEXT,
  state TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE TABLE syncs (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  trigger TEXT NOT NULL,
  outcome TEXT CHECK (outcome IN ('ok', 'partial', 'error', 'cancelled')),
  from_day TEXT,
  to_day TEXT,
  added INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX syncs_account ON syncs(account_id, started_at);

-- What a provider splits its bill by. \`ref\` is the provider's id. Spend a provider does not tie
-- to anything goes to a placeholder source (kind 'none').
CREATE TABLE sources (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  name TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  gone_since TEXT,
  UNIQUE (account_id, kind, ref)
) STRICT;
CREATE TABLE source_names (
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  PRIMARY KEY (source_id, name)
) STRICT, WITHOUT ROWID;

-- The ledger: one line per day, source, item, unit and kind.
--   kind   usage, fee, tax, discount, credit, refund, adjustment, or memo (shown, never totalled)
--   class  reported by the provider, allocated by usage, estimated, incomplete (a minimum), manual
--   origin api, balance (measured), import (a file), legacy (from CostWire 0.1.0), manual
CREATE TABLE entries (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  item TEXT NOT NULL,
  unit TEXT NOT NULL,
  amount INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'usage' CHECK (kind IN ('usage', 'fee', 'purchase', 'tax', 'discount', 'credit', 'refund', 'adjustment', 'memo')),
  class TEXT NOT NULL CHECK (class IN ('reported', 'allocated', 'estimated', 'incomplete', 'manual')),
  origin TEXT NOT NULL CHECK (origin IN ('api', 'balance', 'import', 'legacy', 'manual')),
  raw TEXT,
  basis TEXT,
  sync_id INTEGER,
  import_id INTEGER
) STRICT;
CREATE INDEX entries_by_day ON entries(day, account_id, source_id, unit, kind, class, amount);
CREATE INDEX entries_by_account ON entries(account_id, day);
CREATE INDEX entries_by_source ON entries(source_id, day);

-- Which days of an account are known, and as of when. No row means nothing is known.
CREATE TABLE coverage (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('complete', 'spread', 'partial')),
  reason TEXT,
  known_ms INTEGER,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (account_id, day)
) STRICT, WITHOUT ROWID;

-- Balances as read. An unchanged balance extends \`until\` instead of adding a row.
CREATE TABLE readings (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  unit TEXT NOT NULL,
  at TEXT NOT NULL,
  until TEXT NOT NULL,
  balance INTEGER,
  parts TEXT,
  legacy INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX readings_by_account ON readings(account_id, unit, at);

CREATE TABLE balance_events (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  unit TEXT NOT NULL,
  at TEXT NOT NULL, -- a moment, or only a day when that is all somebody knows
  kind TEXT NOT NULL CHECK (kind IN ('top_up', 'grant', 'refund', 'expiry', 'adjustment')),
  amount INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('provider', 'user')),
  sure INTEGER NOT NULL DEFAULT 0 CHECK (sure IN (0, 1)), -- counts even if the balance shows nothing of it
  ref TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX balance_events_ref ON balance_events(account_id, ref) WHERE ref IS NOT NULL;
CREATE INDEX balance_events_by_account ON balance_events(account_id, unit, at);

-- A finished day whose total the provider changed afterwards.
CREATE TABLE revisions (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  unit TEXT NOT NULL,
  before INTEGER NOT NULL,
  after INTEGER NOT NULL,
  seen_at TEXT NOT NULL,
  sync_id INTEGER
) STRICT;
CREATE INDEX revisions_by_account ON revisions(account_id, day);

-- A merged project keeps its row and points at the project it went into, so separating them
-- again is one update.
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  merged_into INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  origin TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'matched', 'imported')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- Who pays for what: a source or a whole account, in full or in millionths, for a span of days
-- (\`until_day\` is the first day it no longer applies). \`project_id\` NULL is a decision too:
-- "leave this unassigned".
CREATE TABLE assignments (
  id INTEGER PRIMARY KEY,
  source_id INTEGER REFERENCES sources(id) ON DELETE CASCADE,
  account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  share INTEGER NOT NULL DEFAULT 1000000 CHECK (share > 0 AND share <= 1000000),
  environment TEXT CHECK (environment IN ('production', 'staging', 'development')),
  from_day TEXT,
  until_day TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('manual', 'matched', 'imported')),
  created_at TEXT NOT NULL,
  CHECK ((source_id IS NULL) <> (account_id IS NULL))
) STRICT;
CREATE INDEX assignments_source ON assignments(source_id);
CREATE INDEX assignments_account ON assignments(account_id);

-- Rules for sources that do not exist yet, from projects.json.
CREATE TABLE project_rules (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider TEXT,
  value TEXT NOT NULL,
  environment TEXT CHECK (environment IN ('production', 'staging', 'development')),
  UNIQUE (project_id, provider, value)
) STRICT;

-- Undo log for project mapping: the whole mapping before and after each change.
CREATE TABLE changes (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  summary TEXT NOT NULL,
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  undone_at TEXT
) STRICT;

CREATE TABLE credits (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('account', 'provider', 'source', 'project')),
  target TEXT NOT NULL,
  unit TEXT NOT NULL,
  every INTEGER,
  period TEXT CHECK (period IN ('day', 'week', 'month', 'quarter', 'year')),
  anchor TEXT,
  starts_on TEXT,
  ends_on TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE credit_amounts (
  credit_id INTEGER NOT NULL REFERENCES credits(id) ON DELETE CASCADE,
  from_day TEXT NOT NULL,
  amount INTEGER NOT NULL,
  PRIMARY KEY (credit_id, from_day)
) STRICT, WITHOUT ROWID;

CREATE TABLE budgets (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('all', 'project', 'provider', 'account')),
  target TEXT,
  unit TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  every INTEGER NOT NULL DEFAULT 1,
  period TEXT NOT NULL DEFAULT 'month' CHECK (period IN ('day', 'week', 'month', 'quarter', 'year')),
  anchor TEXT NOT NULL DEFAULT '2000-01-01',
  basis TEXT NOT NULL DEFAULT 'net' CHECK (basis IN ('net', 'gross')),
  include_expenses INTEGER NOT NULL DEFAULT 1,
  warn_at TEXT NOT NULL DEFAULT '[80,100]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'other',
  unit TEXT NOT NULL,
  every INTEGER,
  period TEXT CHECK (period IN ('day', 'week', 'month', 'quarter', 'year')),
  starts_on TEXT NOT NULL,
  ends_on TEXT,
  trial_until TEXT,
  environment TEXT CHECK (environment IN ('production', 'staging', 'development')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE expense_prices (
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  from_day TEXT NOT NULL,
  amount INTEGER NOT NULL,
  PRIMARY KEY (expense_id, from_day)
) STRICT, WITHOUT ROWID;
CREATE TABLE expense_pauses (
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  from_day TEXT NOT NULL,
  until_day TEXT,
  PRIMARY KEY (expense_id, from_day)
) STRICT, WITHOUT ROWID;
CREATE TABLE expense_shares (
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  share INTEGER NOT NULL CHECK (share > 0 AND share <= 1000000),
  PRIMARY KEY (expense_id, project_id)
) STRICT, WITHOUT ROWID;

-- Money coming in, entered by hand: once, or repeating.
--   passed_on   what was taken for someone else: the share of your sellers, or sales tax
-- A new amount from some day on is an entry of its own. \`anchor\` is the day its payments are
-- counted from when that was before its first day, so they keep the rhythm they had.
CREATE TABLE revenue (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('income', 'refund', 'discount', 'passed_on', 'fee')),
  unit TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  every INTEGER,
  period TEXT CHECK (period IN ('day', 'week', 'month', 'quarter', 'year')),
  anchor TEXT,
  starts_on TEXT NOT NULL,
  ends_on TEXT,
  note TEXT NOT NULL DEFAULT '',
  import_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
-- Money coming in, read from a provider (Stripe), per day.
CREATE TABLE revenue_days (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('income', 'refund', 'discount', 'passed_on', 'fee')),
  unit TEXT NOT NULL,
  amount INTEGER NOT NULL,
  sync_id INTEGER,
  UNIQUE (account_id, source_id, day, type, unit)
) STRICT;

CREATE TABLE alerts (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'warning', 'info')),
  scope TEXT NOT NULL DEFAULT '{}',
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '[]',
  action TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'dismissed', 'snoozed', 'resolved')),
  snoozed_until TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  times INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE alert_history (
  id INTEGER PRIMARY KEY,
  alert_id INTEGER NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  state TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL
) STRICT;
CREATE INDEX alert_history_alert ON alert_history(alert_id, at);

-- 1 unit of base = rate units of quote, on that day, from that source.
CREATE TABLE fx_rates (
  source TEXT NOT NULL,
  base TEXT NOT NULL,
  quote TEXT NOT NULL,
  day TEXT NOT NULL,
  rate TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (source, base, quote, day)
) STRICT, WITHOUT ROWID;

CREATE TABLE imports (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  file TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL,
  account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  accepted INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  from_day TEXT,
  to_day TEXT,
  mode TEXT CHECK (mode IN ('replace', 'add')),
  detail TEXT NOT NULL DEFAULT '{}',
  undone_at TEXT
) STRICT;
CREATE INDEX imports_account ON imports(account_id, from_day);
-- What a file with charges said. The ledger is made from these lines: of two files about the same
-- day the later one counts, unless it was added to the earlier one. So a file can be taken out
-- again, and what it had replaced is back.
CREATE TABLE import_lines (
  id INTEGER PRIMARY KEY,
  import_id INTEGER NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  line INTEGER NOT NULL, -- where in the file; the first one when several lines were alike
  lines INTEGER NOT NULL DEFAULT 1,
  day TEXT NOT NULL,
  item TEXT NOT NULL,
  unit TEXT NOT NULL,
  amount INTEGER NOT NULL,
  kind TEXT NOT NULL,
  raw TEXT
) STRICT;
CREATE INDEX import_lines_by_day ON import_lines(import_id, day);
CREATE INDEX import_lines_by_source ON import_lines(source_id);

-- One writer at a time across processes, with an expiry so a crash cannot hold it forever.
CREATE TABLE locks (name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL) STRICT, WITHOUT ROWID;
`,
  },
  {
    // How much was used, in billionths like the amounts, and what is counted: 'tokens', 'hours'. Both
    // or neither. Without them nobody said how much it was, which is not the same as nothing.
    name: 'quantities',
    sql: `
ALTER TABLE entries ADD COLUMN quantity INTEGER CHECK (quantity > 0);
ALTER TABLE entries ADD COLUMN measure TEXT;
`,
  },
  {
    // 0.1.0 said it knew 90 days of Resend, which keeps 30. What came from there called the others days
    // without an email (see KEEPS in legacy.mjs). A file may say more about them: countFilesAgain().
    name: 'resend-history',
    sql: `
INSERT INTO meta (key, value)
SELECT 'count_files', 'resend' WHERE EXISTS (SELECT 1 FROM imports i JOIN accounts a ON a.id = i.account_id WHERE a.provider = 'resend' AND i.kind = 'charges' AND i.undone_at IS NULL);
DELETE FROM coverage
WHERE reason IS NOT 'file'
  AND account_id IN (SELECT id FROM accounts WHERE provider = 'resend')
  AND checked_at <= (SELECT MAX(at) FROM imports WHERE kind = 'legacy')
  AND day < date(checked_at, '-29 days')
  AND NOT EXISTS (
    SELECT 1 FROM entries e WHERE e.account_id = coverage.account_id AND e.origin <> 'import' AND e.day <= coverage.day
      AND (e.day = coverage.day OR e.day >= date(coverage.checked_at, '-90 days')));
UPDATE account_sync
SET history_from = (SELECT MIN(c.day) FROM coverage c WHERE c.account_id = account_sync.account_id AND c.reason IS NOT 'file')
WHERE history_from IS NOT NULL AND account_id IN (SELECT id FROM accounts WHERE provider = 'resend');
`,
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;
