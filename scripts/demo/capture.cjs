// Captures the sample data for the static demo.
//
// With the API and the web app running and the demo data seeded, this signs in as each demo
// account in headless Chrome, opens every screen that account can reach, and saves what the API
// answered. The static demo build replays those answers in the browser, so it needs no server.
//
//   npm run demo:capture
//
// Only GET requests are made, so the data is not changed. Tokens are never written out.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, BASE } = require('./cdp.cjs');

const OUT = path.resolve(__dirname, '..', '..', 'apps', 'web', 'demo-data');
const API = '/api/v1';
/** One sign-in refresh per page load, and the API allows 60 a minute from one address. */
const MIN_MS_PER_PAGE = 1300;
/** For a quick trial: stop each account after this many screens (0 means no limit). */
const LIMIT = Number(process.env.DEMO_LIMIT || 0);
const ACCOUNTS = [
  { key: 'owner', label: 'owner' },
  { key: 'manager', label: 'property manager' },
  { key: 'tenant', label: 'tenant' },
  { key: 'vendor-a', label: 'vendor a' },
  { key: 'vendor-b', label: 'vendor b' },
  { key: 'vendor-c', label: 'vendor c' },
];
const ROUTES = ['properties', 'tenants', 'leases', 'invoices', 'payments', 'expenses', 'maintenance', 'vendors', 'work-orders', 'quotation-requests'];
const FILE_URL = /\/api\/v1\/files\/([0-9a-f-]{36})\/content\?token=[A-Za-z0-9._~%-]+/g;
const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'application/pdf': 'pdf' };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Collects the ids of every attached file mentioned anywhere in an answer. */
function fileIds(value, found) {
  if (Array.isArray(value)) {
    for (const item of value) fileIds(item, found);
  } else if (value && typeof value === 'object') {
    if (typeof value.id === 'string' && typeof value.mime_type === 'string' && typeof value.original_name === 'string') found.add(value.id);
    for (const item of Object.values(value)) fileIds(item, found);
  }
}

function requestKey(pathname, searchParams) {
  const pairs = [...searchParams.entries()].sort(([a, x], [b, y]) => (a === b ? x.localeCompare(y) : a.localeCompare(b)));
  const query = new URLSearchParams(pairs).toString();
  return query ? `${pathname}?${query}` : pathname;
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'files'), { recursive: true });

  const browser = await launch(path.join(os.tmpdir(), 'niwas-demo-capture'));
  const pending = new Map();
  const fileTypes = new Map();
  const routeIds = Object.fromEntries(ROUTES.map((name) => [name, new Set()]));
  let inflight = 0;
  let lastActivity = Date.now();
  let records = new Map();
  let session = null;
  let accountsBody = null;

  async function saveFile(id, signedUrl) {
    if (fileTypes.has(id)) return;
    fileTypes.set(id, null);
    try {
      const response = await fetch(BASE + signedUrl);
      if (!response.ok) return;
      const extension = TYPES[(response.headers.get('content-type') || '').split(';')[0].trim()];
      if (!extension) return;
      fs.writeFileSync(path.join(OUT, 'files', `${id}.${extension}`), Buffer.from(await response.arrayBuffer()));
      fileTypes.set(id, extension);
    } catch {
      /* the screen shows its "could not load" state for this file */
    }
  }

  browser.on(async (message) => {
    const params = message.params || {};
    if (message.method === 'Network.requestWillBeSent') {
      let url;
      try {
        url = new URL(params.request.url);
      } catch {
        return;
      }
      if (!url.pathname.startsWith(`${API}/`)) return;
      if (pending.has(params.requestId)) return; // a redirect reuses the id
      pending.set(params.requestId, { method: params.request.method, path: url.pathname.slice(API.length), search: url.searchParams, status: 0 });
      inflight += 1;
      lastActivity = Date.now();
    } else if (message.method === 'Network.responseReceived') {
      const entry = pending.get(params.requestId);
      if (entry) entry.status = params.response.status;
    } else if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') {
      const entry = pending.get(params.requestId);
      if (!entry) return;
      pending.delete(params.requestId);
      try {
        if (message.method !== 'Network.loadingFinished' || entry.status !== 200) return;
        if (/^\/files\/[0-9a-f-]{36}\/content$/.test(entry.path)) return; // bytes are fetched by saveFile
        const wanted = entry.method === 'GET' || (entry.method === 'POST' && entry.path === '/auth/login');
        if (!wanted) return;
        const { body, base64Encoded } = await browser.send('Network.getResponseBody', { requestId: params.requestId });
        const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
        if (entry.path === '/auth/login') {
          session = JSON.parse(text);
        } else if (entry.path === '/dev/demo-accounts') {
          accountsBody = JSON.parse(text);
        } else if (!entry.path.startsWith('/auth/')) {
          JSON.parse(text); // only JSON answers are kept
          const jobs = [];
          for (const match of text.matchAll(FILE_URL)) jobs.push(saveFile(match[1], match[0]));
          await Promise.all(jobs);
          records.set(requestKey(entry.path, entry.search), text);
        }
      } catch {
        /* not JSON, or the body was gone: nothing to keep */
      } finally {
        inflight -= 1;
        lastActivity = Date.now();
      }
    }
  });

  /** Waits until the page has stopped talking to the API for a moment. */
  async function settle(startedAt) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (inflight <= 0 && Date.now() - lastActivity > 450 && Date.now() - startedAt > 700) break;
      await sleep(100);
    }
    const spent = Date.now() - startedAt;
    if (spent < MIN_MS_PER_PAGE) await sleep(MIN_MS_PER_PAGE - spent);
  }

  const LINKS = `[...document.querySelectorAll('a[href]')].map((link) => { try { const url = new URL(link.href); return url.origin === location.origin ? url.pathname + url.search : ''; } catch { return ''; } }).filter((href) => href && !href.startsWith('/api/') && href !== '/login' && href !== '/register')`;

  const summary = [];
  try {
    const accounts = [];
    for (const account of ACCOUNTS) {
      records = new Map();
      session = null;
      await browser.size(1280, 900);
      await browser.signIn(account.label);
      await settle(Date.now());
      if (!session) throw new Error(`no session captured for ${account.key}`);

      const seen = new Set(['/']);
      const queue = ['/'];
      let visited = 0;
      while (queue.length > 0 && (LIMIT === 0 || visited < LIMIT)) {
        const url = queue.shift();
        const startedAt = Date.now();
        const loaded = browser.once('Page.loadEventFired', 15000);
        await browser.send('Page.navigate', { url: BASE + url });
        await loaded;
        await settle(startedAt);
        visited += 1;
        const pathname = url.split('?')[0];
        const parts = pathname.split('/').filter(Boolean);
        if (parts.length >= 2 && routeIds[parts[0]] && /^[0-9a-f-]{36}$/.test(parts[1])) routeIds[parts[0]].add(parts[1]);
        for (const href of await browser.evaluate(LINKS)) {
          if (!seen.has(href)) {
            seen.add(href);
            queue.push(href);
          }
        }
        if (visited % 50 === 0) console.log(`${account.key}: ${visited} screens, ${queue.length} to go`);
      }

      // Two things no screen asks for on its own: the plain, unfiltered form of every list that was
      // only seen with filters (so the demo can answer other filter choices by narrowing it down
      // itself), and the link to every attached file, which a screen only asks for when it is opened.
      const bases = new Set();
      for (const key of records.keys()) {
        const [base, query] = key.split('?');
        if (query && !records.has(base)) bases.add(base);
      }
      const attached = new Set();
      for (const text of records.values()) fileIds(JSON.parse(text), attached);
      for (const id of attached) {
        if (!records.has('/files/' + id + '/download-url')) bases.add('/files/' + id + '/download-url');
      }
      if (bases.size > 0) {
        await browser.evaluate(`(async () => {
          const refreshed = await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } });
          const token = (await refreshed.json()).data.access_token;
          for (const path of ${JSON.stringify([...bases])}) {
            try { await fetch('/api/v1' + path, { headers: { Accept: 'application/json', Authorization: 'Bearer ' + token } }); } catch {}
          }
          return true;
        })()`);
        await settle(Date.now());
      }

      // Write this account's answers. Signed file links become paths inside the demo, and the
      // access token is replaced: the demo has no server to present it to.
      const requests = {};
      for (const [key, text] of records) {
        const rewritten = text.replace(FILE_URL, (whole, id) => (fileTypes.get(id) ? `__DEMO_BASE__/demo/files/${id}.${fileTypes.get(id)}` : whole.replace(/token=.*/, 'token=expired')));
        const hash = crypto.createHash('sha1').update(rewritten).digest('hex').slice(0, 16);
        fs.writeFileSync(path.join(OUT, 'data', `${hash}.json`), rewritten);
        requests[key] = hash;
      }
      const cleaned = JSON.parse(JSON.stringify(session), (name, value) => (/token/i.test(name) ? 'demo' : value));
      fs.mkdirSync(path.join(OUT, account.key), { recursive: true });
      fs.writeFileSync(path.join(OUT, account.key, 'index.json'), JSON.stringify({ session: cleaned, requests }));
      const user = (cleaned.data && cleaned.data.user) || {};
      accounts.push({ key: account.key, phone: user.phone || user.phone_e164 || '' });
      summary.push(`${account.key}: ${visited} screens, ${records.size} answers`);
      console.log(summary[summary.length - 1]);
    }

    if (!accountsBody) throw new Error('the demo account list was not captured');
    fs.writeFileSync(path.join(OUT, 'accounts.json'), JSON.stringify({ accounts, response: accountsBody }));
    fs.writeFileSync(path.join(OUT, 'routes.json'), JSON.stringify(Object.fromEntries(ROUTES.map((name) => [name, [...routeIds[name]].sort()])), null, 1));
    fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify({ captured_at: new Date().toISOString() }));
    console.log(`done: ${fs.readdirSync(path.join(OUT, 'data')).length} data files, ${fs.readdirSync(path.join(OUT, 'files')).length} photos and documents`);
  } catch (error) {
    console.error('capture failed:', error && error.stack ? error.stack : error);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
