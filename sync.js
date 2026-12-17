// Sync between devices, through the Supabase project. Each device keeps its own full copy
// of progress, as before; the online copy is shared, and the two are merged, never replaced.
//
// The publishable key below is meant to be public: by itself it opens nothing. The row rules
// in tools/supabase.sql decide who can read or change what (each person only their own row).
(function (root) {
'use strict';
const SB_URL = 'https://pppxyppqdwkjjpyohbpn.supabase.co';
const SB_KEY = 'sb_publishable_9JpO8dCWMijVZ7IxTpc82Q_4aUsbGgL';
const AUTH_KEY = 'hebrew-cards-auth';           // sign-in, kept apart from progress so it's never in a backup
const SAFE_KEY = 'hebrew-cards-v1-before-sync'; // this device's progress as it was before its first sync
const WAIT = 8000;                              // send changes this long after the last answer

/* ------------------------------------------------------------ merging */
// What travels between devices. Filters (what you picked to study), and which words have
// arrived in the Inbox, stay with each device.
const SYNCED = ['cards', 'stats', 'log', 'edits', 'added', 'gone', 'settings', 'setAt', 'wipedAt'];
const obj = o => (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
const num = n => (typeof n === 'number' && isFinite(n)) ? n : 0;
const ymd = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

// "Reset all progress" on one device: what the other side had from before then is dropped.
function after(d, t) {
  if (!t || num(d.wipedAt) >= t) return d;
  const cards = {}, log = {}, stats = {}, day = ymd(t);
  for (const [k, c] of Object.entries(obj(d.cards))) if (c && num(c.last) > t) cards[k] = c;
  for (const [k, es] of Object.entries(obj(d.log))) { const keep = Array.isArray(es) ? es.filter(e => Array.isArray(e) && e[0] * 1000 > t) : []; if (keep.length) log[k] = keep; }
  for (const [k, s] of Object.entries(obj(d.stats))) if (k > day) stats[k] = s;
  return Object.assign({}, d, {cards, log, stats, edits: {}});
}

// Combine two copies of progress. Nothing either side learned is lost:
// - every answer from both is kept in the review log;
// - each card follows whichever side answered it most recently, unless it was reset after that;
// - each day's counts take the larger of the two (both sides add to the same synced total);
// - word edits, added words and settings follow whichever was changed last;
// - a word deleted on either side stays deleted.
function merge(a, b) {
  a = obj(a); b = obj(b);
  const wipedAt = Math.max(num(a.wipedAt), num(b.wipedAt));
  const A = after(a, wipedAt), B = after(b, wipedAt);

  const gone = Object.assign({}, obj(A.gone));
  for (const [id, t] of Object.entries(obj(B.gone))) gone[id] = Math.max(num(gone[id]), num(t));
  const isGone = k => gone[k.split(':')[0]] !== undefined;

  const log = {};
  for (const src of [A.log, B.log]) for (const [k, es] of Object.entries(obj(src))) {
    if (isGone(k) || !Array.isArray(es)) continue;
    const m = log[k] || (log[k] = new Map());
    for (const e of es) {
      if (!Array.isArray(e) || !(e[0] > 0)) continue;
      const id = e[0] + ':' + e[1], had = m.get(id);
      if (!had || e.length > had.length) m.set(id, e);
    }
  }
  for (const k of Object.keys(log)) { log[k] = [...log[k].values()].sort((x, y) => x[0] - y[0]); if (!log[k].length) delete log[k]; }

  const cards = {}, ac = obj(A.cards), bc = obj(B.cards);
  for (const k of new Set(Object.keys(ac).concat(Object.keys(bc)))) {
    if (isGone(k)) continue;
    const x = ac[k], y = bc[k];
    let c = !x ? y : !y ? x : (num(y.last) > num(x.last) ? y : x);
    const reset = (log[k] || []).reduce((m, e) => e[1] === 0 ? Math.max(m, e[0] * 1000) : m, 0);
    if (c && reset && reset >= num(c.last)) c = null;
    if (c) cards[k] = c;
  }

  const stats = {}, as = obj(A.stats), bs = obj(B.stats);
  for (const day of new Set(Object.keys(as).concat(Object.keys(bs)))) {
    const x = obj(as[day]), y = obj(bs[day]), s = {};
    for (const f of new Set(Object.keys(x).concat(Object.keys(y)))) s[f] = Math.max(num(x[f]), num(y[f]));
    stats[day] = s;
  }

  const edits = {}, ae = obj(A.edits), be = obj(B.edits);
  for (const id of new Set(Object.keys(ae).concat(Object.keys(be)))) {
    const x = ae[id], y = be[id];
    edits[id] = !x ? y : !y ? x : (num(y.at) > num(x.at) ? y : x);
  }

  const added = new Map();
  for (const src of [A.added, B.added]) for (const w of (Array.isArray(src) ? src : [])) {
    if (!w || !w.id || gone[w.id] !== undefined) continue;
    const had = added.get(w.id);
    if (!had || num(w.at) > num(had.at)) added.set(w.id, w);
  }

  const bNewer = num(B.setAt) > num(A.setAt);
  return {
    cards, stats, log, edits, added: [...added.values()], gone,
    settings: Object.assign({}, obj(A.settings), bNewer ? obj(B.settings) : {}),
    setAt: Math.max(num(A.setAt), num(B.setAt)), wipedAt
  };
}
const pick = d => { const o = {}; for (const k of SYNCED) o[k] = d[k]; return o; };
// The same data always gives the same text, whatever order the keys come back in.
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}

/* ------------------------------------------------------------ talking to Supabase */
// app: {get() -> progress, apply(merged), changed()} from app.js
function create(app) {
  let store = null;
  try { store = root.localStorage; } catch (e) {}
  const readAuth = () => { try { return JSON.parse((store && store.getItem(AUTH_KEY)) || 'null'); } catch (e) { return null; } };
  const writeAuth = a => { try { if (a) store.setItem(AUTH_KEY, JSON.stringify(a)); else store.removeItem(AUTH_KEY); } catch (e) {} };
  let auth = readAuth();
  const st = {busy: false, last: (auth && auth.lastSync) || 0, error: ''};
  const tell = () => { try { app.changed(); } catch (e) {} };

  async function call(path, opts) {
    opts = opts || {};
    const headers = {apikey: SB_KEY, 'Content-Type': 'application/json'};
    if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
    if (opts.prefer) headers.Prefer = opts.prefer;
    const res = await fetch(SB_URL + path, {method: opts.method || 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), cache: 'no-store'});
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
    if (!res.ok) { const err = new Error((data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + res.status)); err.status = res.status; err.code = data && (data.error_code || data.code); throw err; }
    return data;
  }
  function keep(s) {
    auth = {email: (s.user && s.user.email) || (auth && auth.email) || '', access: s.access_token, refresh: s.refresh_token,
      exp: Date.now() + num(s.expires_in || 3600) * 1000, lastSync: (auth && auth.lastSync) || 0};
    writeAuth(auth);
  }
  let refreshing = null;
  async function token() {
    if (!auth) throw Object.assign(new Error('Not signed in'), {status: 401});
    if (auth.exp - 60000 > Date.now()) return auth.access;
    if (!refreshing) refreshing = call('/auth/v1/token?grant_type=refresh_token', {method: 'POST', body: {refresh_token: auth.refresh}})
      .then(s => { keep(s); return auth.access; })
      .catch(e => { if (e.status === 400 || e.status === 401 || e.status === 403) { auth = null; writeAuth(null); st.error = 'You were signed out. Sign in again to keep syncing. Your progress is still on this device.'; } throw e; })
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  // Sign in with email and password. With "new", make the account first. Supabase's free plan
  // can't put a code in its emails, and a link would open Safari rather than the home screen app.
  async function signIn(email, password, isNew) {
    let s;
    if (isNew) {
      s = await call('/auth/v1/signup', {method: 'POST', body: {email, password}});
      if (!s || !s.access_token) throw Object.assign(new Error('Confirm your email first'), {code: 'email_not_confirmed'});
    } else s = await call('/auth/v1/token?grant_type=password', {method: 'POST', body: {email, password}});
    keep(s); st.error = '';
    // Before the first sync on this device, keep a copy of its progress as it is now.
    try { if (!store.getItem(SAFE_KEY)) store.setItem(SAFE_KEY, JSON.stringify({saved: new Date().toISOString(), data: app.get()})); } catch (e) {}
    tell();
    return syncNow();
  }
  async function signOut() {
    const a = auth; auth = null; writeAuth(null); st.error = ''; tell();
    try { if (a && a.exp > Date.now()) await call('/auth/v1/logout', {method: 'POST', token: a.access}); } catch (e) {}
  }

  // Fetch the online copy, merge it with this device's, and save the result on both sides.
  // Two devices saving at once can't overwrite each other: a save only goes through if the
  // online copy is still the version this device just read (rev), otherwise it merges again.
  async function once() {
    for (let i = 0; i < 4; i++) {
      const tok = await token();
      const rows = await call('/rest/v1/progress?select=data,rev', {token: tok});
      const row = Array.isArray(rows) && rows[0];
      const local = pick(app.get());
      const merged = merge(local, row ? row.data : null);
      let saved = true;
      if (!row) {
        try { await call('/rest/v1/progress', {method: 'POST', token: tok, body: {data: merged}, prefer: 'return=minimal'}); }
        catch (e) { if (e.status === 409) saved = false; else throw e; }
      } else if (canon(merged) !== canon(row.data)) {
        const out = await call('/rest/v1/progress?rev=eq.' + row.rev, {method: 'PATCH', token: tok, body: {data: merged, rev: row.rev + 1}, prefer: 'return=representation'});
        saved = Array.isArray(out) && out.length > 0;
      }
      if (!saved) continue;
      if (canon(merged) !== canon(local)) app.apply(merged);
      return;
    }
    throw new Error('Another device kept saving at the same time. Try again in a moment.');
  }
  let running = null, again = false, timer = null;
  function syncNow() {
    clearTimeout(timer); timer = null;
    if (!auth) return Promise.resolve();
    if (running) { again = true; return running; }
    st.busy = true; tell();
    running = once().then(() => {
      st.last = Date.now(); st.error = '';
      if (auth) { auth.lastSync = st.last; writeAuth(auth); }
    }, e => {
      if (!auth) return;
      st.error = (root.navigator && root.navigator.onLine === false) ? "You're offline. Your progress is saved on this device and will sync when you're back online." : "Couldn't sync just now (" + e.message + "). Your progress is saved on this device.";
    }).then(() => {
      running = null; st.busy = false; tell();
      if (again) { again = false; return syncNow(); }
    });
    return running;
  }
  function soon() { if (!auth) return; clearTimeout(timer); timer = setTimeout(syncNow, WAIT); }

  if (root.document) {
    root.document.addEventListener('visibilitychange', () => { if (root.document.visibilityState === 'visible') syncNow(); else if (timer) syncNow(); });
    root.addEventListener('online', () => syncNow());
  }
  return {
    status: () => ({signedIn: !!auth, email: auth ? auth.email : '', busy: st.busy, last: st.last, error: st.error}),
    signIn, signOut, syncNow, soon
  };
}

const api = {merge, canon, create, SAFE_KEY};
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HebrewSync = api;
})(typeof window !== 'undefined' ? window : globalThis);
