// The demo's server, in a worker of the browser: CostWire itself, asked the way the real one is.
// It has no network and no files. What someone changes in it is gone when the page is closed.
import './globals.js';
import './program/server/server.mjs';
import './program/app/errors.mjs';
import './program/app/json.mjs';
import './program/engine/money.mjs';
import './program/store/db.mjs';
import './program/store/schema.mjs';
import './program/server/api.mjs';
import './program/sync/run.mjs';
import './program/engine/days.mjs';
import './program/providers/index.mjs';
import './program/providers/contract.mjs';
import './program/engine/units.mjs';
import './program/providers/anthropic.mjs';
import './program/sync/http.mjs';
import './program/sync/parts.mjs';
import './program/providers/aws.mjs';
import './program/providers/cloudflare.mjs';
import './program/providers/deepgram.mjs';
import './program/providers/deepseek.mjs';
import './program/providers/digitalocean.mjs';
import './program/providers/elevenlabs.mjs';
import './program/providers/fal.mjs';
import './program/providers/github.mjs';
import './program/providers/google.mjs';
import './program/providers/minimax.mjs';
import './program/providers/mongodb.mjs';
import './program/providers/openai.mjs';
import './program/providers/openrouter.mjs';
import './program/providers/railway.mjs';
import './program/providers/replicate.mjs';
import './program/providers/resend.mjs';
import './program/providers/runpod.mjs';
import './program/providers/stripe.mjs';
import './program/providers/supabase.mjs';
import './program/providers/together.mjs';
import './program/providers/twilio.mjs';
import './program/providers/vast.mjs';
import './program/providers/vercel.mjs';
import './program/providers/xai.mjs';
import './program/secrets/index.mjs';
import './program/store/ledger.mjs';
import './program/engine/balance.mjs';
import './program/engine/coverage.mjs';
import './program/app/accounts.mjs';
import './program/app/keys.mjs';
import './program/app/accounts-view.mjs';
import './program/engine/attribution.mjs';
import './program/engine/figures.mjs';
import './program/app/alerts.mjs';
import './program/engine/anomaly.mjs';
import './program/app/budgets.mjs';
import './program/store/book.mjs';
import './program/engine/credits.mjs';
import './program/engine/forecast.mjs';
import './program/engine/schedule.mjs';
import './program/engine/fx.mjs';
import './program/app/input.mjs';
import './program/app/query.mjs';
import './program/app/names.mjs';
import './program/app/spend.mjs';
import './program/app/credits.mjs';
import './program/app/expenses.mjs';
import './program/app/projects.mjs';
import './program/app/remaining.mjs';
import './program/app/settings.mjs';
import './program/app/imports.mjs';
import './program/app/columns.mjs';
import './program/app/csv.mjs';
import './program/app/backups.mjs';
import './program/app/context.mjs';
import './program/app/change.mjs';
import './program/engine/change.mjs';
import './program/app/planning.mjs';
import './program/engine/simulation.mjs';
import './program/app/customers.mjs';
import './program/app/finance-records.mjs';
import './program/app/savings.mjs';
import './program/app/usage-rates.mjs';
import './program/app/revenue.mjs';
import './program/app/calendar.mjs';
import './program/app/brief.mjs';
import './program/app/financials.mjs';
import './program/app/brief-file.mjs';
import './program/app/desktop.mjs';
import './program/app/invoices.mjs';
import './program/app/invoice-pdf.mjs';
import './program/app/fx.mjs';
import './program/app/investigate.mjs';
import './program/app/overview.mjs';
import './program/app/dashboard.mjs';
import './program/app/project-page.mjs';
import './program/app/reports.mjs';
import './program/app/version.mjs';
import './program/app/paths.mjs';
import './program/app/state.mjs';
import './program/app/v0.mjs';
import './program/server/guard.mjs';
import './program/server/sessions.mjs';
import './program/server/running.mjs';
import './program/demo/demo.mjs';
import './program/demo/data.mjs';
import './program/engine/text.mjs';
import { NOW } from './package.js';
import { demoBox } from './program/demo/demo.mjs';
import { createHandler } from './program/server/server.mjs';

// Everything is loaded. From here on nothing in here could reach anyone, even if it tried.
for (const way of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts']) globalThis[way] = undefined;

const demo = demoBox({ now: NOW, log: (err) => console.error(err) });
const handle = createHandler({
  app: null, demo, files: { send: () => false }, log: (err) => console.error(err),
  // Only the page that started this worker can talk to it.
  guard: { needsToken: false, refusal: async () => null, closed: () => null, signIn: () => ({ cookie: '' }), signOut: () => '' },
});

/** One request, answered by the code that answers the real ones. */
const answer = ({ method, url, body }) => new Promise((resolve) => {
  const res = {
    headersSent: false,
    writeHead(status, headers) {
      Object.assign(res, { headersSent: true, status, headers });
      return res;
    },
    end(bytes) { resolve({ status: res.status, type: res.headers['content-type'], name: res.headers['content-disposition'], body: bytes }); },
    destroy() { resolve({ status: 500, type: 'text/plain', body: '' }); },
    once() {},
  };
  const req = { method, url, headers: { 'content-type': 'application/json' }, async * iterator() { if (body) yield Buffer.from(body); } };
  handle(req, res);
});

demo.app; // made now, not when the first question comes
addEventListener('message', async ({ data: { id, ...asked } }) => postMessage({ id, ...await answer(asked) }));
postMessage({ ready: true });
