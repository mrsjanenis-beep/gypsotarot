// Talks to Supabase over its REST APIs with plain fetch (no npm packages needed).
'use strict';
const E = process.env;
const BASE = (E.SUPABASE_URL || '').replace(/\/+$/, '');
const PUB = E.SUPABASE_ANON_KEY || E.SUPABASE_PUBLISHABLE_KEY || '';
const SECRET = E.SUPABASE_SERVICE_ROLE_KEY || E.SUPABASE_SECRET_KEY || '';
const BUCKET = E.SLIP_BUCKET || 'slips';

// New-style keys (sb_publishable_ / sb_secret_) go only in the apikey header; legacy JWT keys also go in Authorization.
function keyHeaders(key, userJwt) {
  const h = { apikey: key };
  if (userJwt) h.Authorization = 'Bearer ' + userJwt;
  else if (!key.startsWith('sb_')) h.Authorization = 'Bearer ' + key;
  return h;
}
class SbError extends Error { constructor(status, body) { super(`Supabase ${status}: ${JSON.stringify(body).slice(0, 300)}`); this.status = status; this.body = body; } }

async function call(url, opt) {
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  let body = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!r.ok) throw new SbError(r.status, body);
  return body;
}

// Database (service role: bypasses row level security; only ever used on the server)
const rest = (method, pathq, body, prefer) => call(`${BASE}/rest/v1/${pathq}`, {
  method, headers: { ...keyHeaders(SECRET), 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const enc = v => encodeURIComponent(String(v));
const db = {
  one: async (table, query) => (await rest('GET', `${table}?${query}&limit=1`))[0] || null,
  list: (table, query) => rest('GET', `${table}?${query}`),
  insert: async (table, row) => (await rest('POST', table, row, 'return=representation'))[0],
  update: (table, query, patch) => rest('PATCH', `${table}?${query}`, patch, 'return=representation'),
  rpc: (fn, args) => rest('POST', `rpc/${fn}`, args),
  enc
};

// Auth (publishable/anon key, as a browser would)
const auth = (method, path, body, userJwt) => call(`${BASE}/auth/v1/${path}`, {
  method, headers: { ...keyHeaders(PUB, userJwt), 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body)
});

// Auth admin (secret key): used to undo a sign-up whose username was taken at the last moment
const authAdmin = (method, path) => call(`${BASE}/auth/v1/admin/${path}`, { method, headers: { ...keyHeaders(SECRET) } });

// Storage for slip images (private bucket)
const storage = {
  upload: (path, buf, mime) => call(`${BASE}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST', headers: { ...keyHeaders(SECRET), 'Content-Type': mime, 'x-upsert': 'true' }, body: buf }),
  signedUrl: async (path, seconds = 600) => {
    const j = await call(`${BASE}/storage/v1/object/sign/${BUCKET}/${path}`, {
      method: 'POST', headers: { ...keyHeaders(SECRET), 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: seconds }) });
    const u = j.signedURL || j.signedUrl;
    return u.startsWith('http') ? u : `${BASE}/storage/v1${u}`;
  }
};

module.exports = { db, auth, authAdmin, storage, SbError, configured: !!(BASE && PUB && SECRET) };
