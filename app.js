{
'use strict';
/* ------------------------------------------------------------ data */
const BASE = window.HEBREW_WORDS || [];
const CATS = window.HEBREW_CATEGORIES || [];
const CAT_NAME = Object.fromEntries(CATS.map(c => [c.id, c.name]));
const SOURCES = [
  {id: 'duolingo', name: 'Duolingo'}, {id: 'preply', name: 'Preply'},
  {id: 'textbook', name: 'Textbook'}, {id: 'mine', name: 'Added by me'},
  {id: 'inbox', name: 'Sent to me'}, {id: 'algoapp', name: 'AlgoApp'}];
const SRC_NAME = Object.fromEntries(SOURCES.map(s => [s.id, s.name]));
const NEW_ORDER = {inbox: 0, mine: 0, preply: 1, duolingo: 1, algoapp: 1, textbook: 2};
const SCHED = window.HebrewSchedule; // when a word comes back (schedule.js)
const MIN = 6e4, AHEAD = 20 * MIN, IVL_MAX = SCHED.IVL_MAX;
const KEY = 'hebrew-cards-v1';

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const NQ = /[֑-ׇ]/g;
const bare = s => String(s || '').replace(NQ, '').replace(/[־]/g, '');
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clone = o => JSON.parse(JSON.stringify(o));

/* ------------------------------------------------------------ storage */
let store = null;
try { store = window.localStorage; store.setItem('_t', '1'); store.removeItem('_t'); } catch (e) { store = null; }
const DEF = {
  cards: {}, stats: {}, log: {}, edits: {}, added: [], seen: null, arrived: [],
  gone: {}, setAt: 0, wipedAt: 0, // for sync: words deleted (id: when), when settings last changed, when progress was last reset
  settings: {newPerDay: 20, newV: 2, dailyGoal: 10, keep: 90, target: null, vowels: 'always', translit: true, autoplay: true},
  filters: {cats: {}, srcs: {}, dir: 'he'},
  plan: null // today's pace for the study target, worked out once a day on each device
};
function load(src) {
  let v = src || null;
  if (!v) { try { v = JSON.parse((store && store.getItem(KEY)) || 'null'); } catch (e) { v = null; } }
  const d = clone(DEF);
  if (v && typeof v === 'object') {
    for (const k of Object.keys(d)) if (v[k] !== undefined) d[k] = v[k];
    d.settings = Object.assign(clone(DEF.settings), v.settings || {});
    // 22 Dec 2026: the usual new words per day went from 10 to 20. Progress saved before then (no newV) moves up
    // once if it was still on 10. Any other number was picked by hand, and picking 10 again sticks.
    if (v.settings && !v.settings.newV && v.settings.newPerDay === 10) d.settings.newPerDay = DEF.settings.newPerDay;
    d.filters = Object.assign(clone(DEF.filters), v.filters || {});
    const t = d.settings.target; // a damaged target is dropped, so it can't stop the app from opening
    if (t && !(/^\d{4}-\d\d-\d\d$/.test(t.date) && t.pct > 0 && t.pct <= 100)) d.settings.target = null;
  }
  // Keep only log entries that make sense, so a damaged backup can't block a word from being studied.
  const log = d.log && typeof d.log === 'object' ? d.log : {};
  d.log = {};
  for (const k of Object.keys(log)) { const ok = Array.isArray(log[k]) ? log[k].filter(e => Array.isArray(e) && e[0] > 0 && e[1] >= 0 && e[1] <= 4) : []; if (ok.length) d.log[k] = ok; }
  // Progress from before the review log (12 Dec 2026) only kept each card's latest answer: start its log with that.
  // Cards started from AlgoApp are left out: the log is only for answers given here.
  for (const k of Object.keys(d.cards)) { const c = d.cards[k]; if (!d.log[k] && c && c.last && c.lastG && !c.algo) d.log[k] = [[Math.floor(c.last / 1000), c.lastG]]; }
  return d;
}
let D = load();
function saveHere() { try { store && store.setItem(KEY, JSON.stringify(D)); } catch (e) { toast('Could not save on this device.'); } }
function save() { saveHere(); if (sync) sync.soon(); }
// Sync between devices (sync.js). Off until you sign in, in Settings.
let sync = null;

/* ------------------------------------------------------------ dates */
const sod = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (t, n) => { const d = new Date(sod(t)); d.setDate(d.getDate() + n); return d.getTime(); };
const ymd = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const today = now => { const k = ymd(now || Date.now()); return (D.stats[k] = D.stats[k] || {new: 0, rev: 0, extra: 0}); };
function streak() {
  let n = 0, t = Date.now();
  if (!(D.stats[ymd(t)] || {}).rev) t = addDays(t, -1);
  while ((D.stats[ymd(t)] || {}).rev) { n++; t = addDays(t, -1); }
  return n;
}

/* ------------------------------------------------------------ words */
// A word whose progress came from AlgoApp also counts as an AlgoApp word. That isn't in words.js:
// it comes from the progress saved on this device, so the word list itself stays the same everywhere.
const fromAlgo = id => ['he', 'en'].some(d => { const c = D.cards[id + ':' + d]; return !!(c && c.algo); });
function words() {
  const out = [];
  for (const w of BASE.concat(D.added)) {
    const e = D.edits[w.id];
    let x = e ? Object.assign({}, w, e) : w;
    if (fromAlgo(w.id) && !x.src.includes('algoapp')) x = Object.assign({}, x, {src: x.src.concat('algoapp')});
    out.push(x);
  }
  return out;
}
let WORDS = words();
let BY_ID = new Map(WORDS.map(w => [w.id, w]));
function refreshWords() { WORDS = words(); BY_ID = new Map(WORDS.map(w => [w.id, w])); }

const catOn = c => D.filters.cats[c || 'none'] !== false;
const srcOn = w => w.src.some(s => D.filters.srcs[s] !== false);
const selected = () => WORDS.filter(w => !w.off && catOn(w.cat) && srcOn(w));
const dirs = () => D.filters.dir === 'both' ? ['he', 'en'] : [D.filters.dir];
const showHe = (s, place) => {
  const v = D.settings.vowels;
  return (v === 'never' || (v === 'answer' && place === 'front')) ? bare(s) : s;
};
function sayHtml(tr) {
  if (!tr) return '';
  return esc(tr).split(/(\s+|-)/).map(p => /[A-Z]/.test(p) && p === p.toUpperCase() ? '<b>' + p + '</b>' : p).join('');
}
// Forgotten twice, or wrong last time. A word brought over from AlgoApp also counts until its gap reaches a week.
const hardCard = c => c.lapses >= 2 || c.lastG === 1 || !!(c.algo && c.ivl < 7);
function status(w) {
  const cs = ['he', 'en'].map(d => D.cards[w.id + ':' + d]).filter(Boolean);
  if (w.off) return ['off', 'Hidden'];
  if (!cs.length) return ['new', 'New'];
  if (cs.some(hardCard)) return ['hard', 'Hard'];
  if (cs.some(c => c.s === 1 || c.s === 3)) return ['learn', 'Learning'];
  if (cs.some(c => c.s === 2 && c.ivl >= 21)) return ['known', 'Known'];
  return ['rev', 'Reviewing'];
}
const isHard = w => ['he', 'en'].some(d => { const c = D.cards[w.id + ':' + d]; return c && hardCard(c); });

/* ------------------------------------------------------------ audio */
let player = null, PACK = null;
function loadPack() {
  if (PACK !== null) return;
  PACK = false;
  try { fetch('audio-pack.json').then(r => r.ok ? r.json() : false).then(j => { PACK = j || false; }).catch(() => {}); } catch (e) {}
}
function speak(text) {
  try {
    const u = new SpeechSynthesisUtterance(bare(text).replace(/[?!]/g, ''));
    u.lang = 'he-IL'; u.rate = 0.9;
    const v = (speechSynthesis.getVoices() || []).find(x => /^he/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } catch (e) { /* no speech on this device */ }
}
function play(w, which) {
  if (!w) return;
  const text = which === 2 && w.pair ? w.pair.he : w.he;
  const has = which === 2 ? w.pa : w.au;
  try { if (player) player.pause(); } catch (e) {}
  if (!has) { speak(text); return; }
  let fell = false;
  const fall = () => { if (!fell) { fell = true; speak(text); } };
  try {
    const name = w.id + (which === 2 ? '-2' : '');
    player = new Audio(PACK && PACK[name] ? 'data:audio/mp4;base64,' + PACK[name] : 'audio/' + name + '.m4a');
    player.onerror = fall;
    const p = player.play();
    if (p && p.catch) p.catch(fall);
  } catch (e) { fall(); }
}
const PLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const playBtn = (id, which, sm) => `<button class="play${sm ? ' sm' : ''}" data-play="${esc(id)}" data-which="${which || 1}" aria-label="Play pronunciation">${PLAY_SVG}</button>`;

/* ------------------------------------------------------------ scheduling */
// How sure to be of a word when it comes back, in percent. The names and numbers are AlgoApp's.
const KEEP = [[85, 'Light'], [90, 'Balanced'], [95, 'Intensive']];
// Reads a progress file made from AlgoApp: one row per word, [word id, memory strength in days, difficulty 1 to 10,
// last answer in unix seconds, its button 1 to 4, answers, times forgotten]. Strength is the gap at which the chance of
// remembering drops to 90%, which is what a card's gap means here too. It only plans: importNow saves it.
function readProgress(text, now) {
  const o = JSON.parse(text);
  if (!o || o.app !== 'hebrew-cards' || o.kind !== 'progress' || !DIRNAME[o.dir] || !Array.isArray(o.cards)) throw new Error('bad file');
  const plan = {dir: o.dir, add: {}, n: 0, due: 0, kept: 0, skipped: 0};
  for (const r of o.cards) {
    const ok = Array.isArray(r) && r.length === 7 && r.slice(1).every(x => Number.isFinite(x) && x >= 0);
    const [id, strength, diff, t, g] = ok ? r : [], last = t * 1000, k = id + ':' + o.dir;
    if (!ok || !BY_ID.has(id) || !t || last > now || ![1, 2, 3, 4].includes(g) || plan.add[k]) { plan.skipped++; continue; }
    if (D.cards[k] || D.log[k]) { plan.kept++; continue; } // studied (or reset) here already: leave it alone
    const ivl = Math.min(IVL_MAX, Math.max(1, Math.round(strength)));
    const ef = Math.round((2.5 - 0.24 * Math.min(5, Math.max(0, diff - 5))) * 100) / 100; // 2.5 up to difficulty 5, then down to 1.3 at 10
    const c = plan.add[k] = {s: 2, ef, ivl, step: 0, reps: 0, lapses: 0, last, lastG: g, due: addDays(last, ivl), algo: r.slice(1)};
    plan.n++; if (c.due <= now) plan.due++;
  }
  return plan;
}
function label(c, now) {
  if (c.s === 2) {
    const d = c.ivl;
    return d < 30 ? d + 'd' : d < 365 ? (Math.round(d / 3.04) / 10) + 'mo' : (Math.round(d / 36.5) / 10) + 'y';
  }
  const m = Math.max(1, Math.round((c.due - now) / MIN));
  return m < 60 ? m + 'm' : Math.round(m / 60) + 'h';
}
/* ------------------------------------------------------------ study target */
// D.settings.target is {date: 'YYYY-MM-DD', pct}: the share of the picked words to have learned by then.
// A word is learned once it waits 30 days or more between reviews (SCHED.LEARNED). While a target is on,
// it sets how many new words come each day in place of the setting.
const PCTS = [50, 60, 70, 80, 90];
const daysTo = (date, now) => Math.round((dayT(date) - sod(now)) / DAY);
const isLearned = c => !!c && c.s === 2 && c.ivl >= SCHED.LEARNED;
const pickedKeys = () => selected().flatMap(w => dirs().map(d => w.id + ':' + d));
function forecastInput(now) {
  const cards = [], ks = pickedKeys(), day = t => Math.round((sod(t) - sod(now)) / DAY);
  let fresh = 0, first = 0, missed = 0;
  for (const k of ks) {
    const c = D.cards[k];
    if (!c) { fresh++; continue; }
    const m = SCHED.memory(c, D.log[k]);
    cards.push({st: m.st, df: m.df, ivl: c.s === 2 ? c.ivl : 0, last: Math.min(0, day(c.last || now)), due: c.s === 2 ? day(c.due) : 0});
  }
  // How often you miss a brand new word, from your own answers, starting from a guess of 3 in 10.
  for (const k of Object.keys(D.log)) { const c = D.cards[k], L = D.log[k]; if (c && !c.algo && c.reps === L.length) { first++; if (L[0][1] === 1) missed++; } }
  return {cards, fresh, keep: D.settings.keep, doneToday: today(now).new || 0, again: (missed + 6) / (first + 20)};
}
function targetNow(now) {
  const t = D.settings.target; if (!t) return null;
  const ks = pickedKeys(), learned = ks.filter(k => isLearned(D.cards[k])).length, days = daysTo(t.date, now);
  const out = {date: t.date, pct: t.pct, total: ks.length, learned, share: ks.length ? learned / ks.length : 0, state: 'on', plan: null};
  if (!ks.length) out.state = 'empty';
  else if (out.share * 100 >= t.pct) out.state = 'done';
  else if (days < 0) out.state = 'past';
  else {
    const key = JSON.stringify([ymd(now), t, D.settings.keep, D.filters, ks.length]);
    if (!D.plan || D.plan.key !== key) { D.plan = Object.assign({key}, SCHED.plan(forecastInput(now), days, t.pct / 100)); saveHere(); }
    out.plan = D.plan; if (!D.plan.ok) out.state = 'soon';
  }
  return out;
}
function pace() { const t = targetNow(Date.now()); return t && t.state === 'on' ? t.plan.pace : D.settings.newPerDay; }
const longDate = t => new Date(t).toLocaleDateString('en-GB', {day: 'numeric', month: 'long', year: 'numeric'});
// What a plan asks for, in a sentence.
function planText(p, date, pct, now) {
  const by = shortDate(dayT(date));
  if (p.ok) return `About ${p.pace} new word${p.pace === 1 ? '' : 's'} and ${Math.round(p.answers)} answers a day (about ${Math.max(1, Math.round(p.answers * history(now).avgMs / MIN))} min) should get you to ${pct}% by ${by}, if you study every day.`;
  return `That's too soon. Even ${p.pace} new words a day would only reach about ${Math.round(p.share * 100)}% by ${by}.` + (p.soonest == null ? ' Try a lower share, or pick fewer words.' : ` The soonest for ${pct}% is about ${shortDate(addDays(now, p.soonest))}.`);
}
function targetCard(now) {
  const t = targetNow(now);
  if (!t) return '<p class="tlink"><button class="link" data-act="target">Set a study target</button></p>';
  const unit = D.filters.dir === 'both' ? 'cards' : 'words', got = Math.floor(t.share * 100);
  const text = {
    empty: () => 'Pick some words below to see how your target is going.',
    done: () => "You've reached your target. New words are back to the number in Settings.",
    past: () => `Your target date has passed, and you got to ${got}% of the ${t.pct}% you were aiming for. Pick a new date to keep going.`,
    soon: () => planText(t.plan, t.date, t.pct, now) + ' Until you change it, new words stay at the number in Settings.',
    on: () => planText(t.plan, t.date, t.pct, now)
  }[t.state]();
  return `<section class="card"><div class="top"><span>Study target</span><span class="tag">${t.pct}% by ${esc(shortDate(dayT(t.date)))}</span></div><div class="pbody">
    <p class="tnum"><b>${fmtFull(t.learned)}</b> of ${fmtFull(t.total)} ${unit} learned (${got}%)</p>
    <div class="tbar" role="img" aria-label="${got}% learned, aiming for ${t.pct}%"><i style="width:${(t.share * 100).toFixed(1)}%"></i><b style="left:${t.pct}%"></b></div>
    <p class="cnote">${esc(text)}</p><button class="btn" data-act="target">Change target</button></div></section>`;
}
function targetSheet() {
  const now = Date.now(), t = D.settings.target;
  let date = t && daysTo(t.date, now) >= 0 ? t.date : null; const pct = t ? t.pct : 80;
  // Start from the day today's pace would get there, so the first suggestion is one that works.
  if (!date) { const d = SCHED.reach(forecastInput(now), D.settings.newPerDay, pct / 100); date = ymd(addDays(now, d == null ? 180 : d + 3)); }
  openSheet(`${sheetTop('Study target')}<div class="pbody">
    <p style="margin:0 0 14px">Pick a date, and the app works out how many new words you need each day. A word counts as learned once it can wait 30 days between reviews. This covers the words you've picked on the Study screen.</p>
    <label class="field"><span>Finish by</span><input type="date" id="t-date" value="${date}" min="${ymd(addDays(now, 1))}" max="${ymd(addDays(now, 365))}"></label>
    <label class="field"><span>How much to learn</span><select id="t-pct">${PCTS.map(n => `<option value="${n}"${n === pct ? ' selected' : ''}>${n}% of the words</option>`).join('')}</select></label>
    <p class="cnote" id="t-say" role="status" style="margin:0 0 14px"></p>
    <div class="row"><button class="btn pri" data-act="target-save">Save target</button>${t ? '<button class="btn danger" data-act="target-off">Remove target</button>' : ''}</div></div>`);
  targetSay();
}
function targetSay() {
  const now = Date.now(), date = val('t-date'), pct = +val('t-pct'), days = date ? daysTo(date, now) : -1, b = $('[data-act=target-save]');
  let say = 'Pick a date from tomorrow up to a year from now.', ok = false;
  if (days >= 1 && days <= 365) {
    const input = forecastInput(now);
    if (!input.cards.length && !input.fresh) say = 'Pick some words on the Study screen first.';
    else { const p = SCHED.plan(input, days, pct / 100); say = planText(p, date, pct, now); ok = p.ok; }
  }
  $('#t-say').textContent = say; b.disabled = !ok;
}

function newLeft() { const t = today(); return Math.max(0, pace() + (t.extra || 0) - (t.new || 0)); }

/* ------------------------------------------------------------ grades and what's due */
// A card's grade is its chance of being remembered right now, on AlgoApp's forgetting curve
// (schedule.js). It keeps fading if a card waits past its day. Cards still in their minute-long
// learning steps count as F.
const DAY = 864e5;
const GRADES = ['F', 'E', 'D', 'C', 'B', 'A'];
function recall(k, now) {
  const c = D.cards[k], t = Math.max(0, (now - (c.last || now)) / DAY);
  if (c.s === 2) return SCHED.curve(t, SCHED.memory(c, D.log[k]).st);
  return Math.min(0.49, SCHED.curve(t, 0.1));
}
const pct100 = r => Math.round(r * 100);
// The letter goes by the rounded percent, so what's on screen never says "90% B".
const letter = r => { const p = pct100(r); return p >= 90 ? 'A' : p >= 80 ? 'B' : p >= 70 ? 'C' : p >= 60 ? 'D' : p >= 50 ? 'E' : 'F'; };
const letterCls = l => l === 'A' || l === 'B' ? 'known' : l === 'C' || l === 'D' ? 'rev' : 'hard';
const DUE = [['now', 'Now'], ['day', '<24hr'], ['week', '<1wk'], ['month', '<30d'], ['later', '30d+']];
// Grade and due counts for a set of words, in the directions being studied.
function summary(ws, now) {
  const out = {cards: 0, neu: 0, started: 0, sum: 0, g: {F: 0, E: 0, D: 0, C: 0, B: 0, A: 0}, due: {now: 0, day: 0, week: 0, month: 0, later: 0}};
  for (const w of ws) for (const d of dirs()) {
    out.cards++;
    const k = w.id + ':' + d, c = D.cards[k];
    if (!c) { out.neu++; continue; }
    const r = recall(k, now);
    out.started++; out.sum += r; out.g[letter(r)]++;
    const left = c.due - now;
    out.due[left <= 0 ? 'now' : left < DAY ? 'day' : left < 7 * DAY ? 'week' : left < 30 * DAY ? 'month' : 'later']++;
  }
  out.score = out.started ? out.sum / out.started : null;
  return out;
}
const pctOf = (n, of) => of ? Math.round(n / of * 100) : 0;
const gradeText = s => s.score == null ? 'Not started' : pct100(s.score) + '% ' + letter(s.score);
const gradeCls = s => s.score == null ? 'off' : letterCls(letter(s.score));
// One word's grade in the directions given (the ones being studied unless said otherwise); with both, the weaker
// one counts. Null if it's hidden or not started.
function wordGrade(w, now, ds) {
  const ks = w.off ? [] : (ds || dirs()).map(d => w.id + ':' + d).filter(k => D.cards[k]);
  if (!ks.length) return null;
  const r = Math.min(...ks.map(k => recall(k, now)));
  return {r, l: letter(r), gap: Math.min(...ks.map(k => D.cards[k].ivl || 0))};
}
const gradeMark = g => g ? `<span class="gr ${letterCls(g.l)}" role="img" aria-label="Grade ${g.l}">${g.l}</span>` : '<span class="gr off" role="img" aria-label="No grade"></span>';

/* ------------------------------------------------------------ study history */
// D.stats keeps one entry per day: new (first answers), rev (all answers), extra,
// plus a1..a4 (Again/Hard/Good/Easy) and ms (time spent). Days before
// 11 Dec 2026 only have new and rev.
const fmtN = n => n >= 1000 ? (Math.round(n / 100) / 10).toString().replace(/\.0$/, '') + 'k' : String(n);
const fmtFull = n => Number(n || 0).toLocaleString('en-GB');
function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.round(s / 60);
  return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
}
const dayT = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
const weekStart = t => { const d = new Date(sod(t)); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d.getTime(); };
const shortDate = t => new Date(t).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'});
function history(now) {
  const h = {rev: 0, neu: 0, a: [0, 0, 0, 0], ms: 0, timed: 0, timedFrom: null, active: 0, best: null, first: null, days: []};
  for (const k of Object.keys(D.stats).sort()) {
    const s = D.stats[k], rev = s.rev || 0;
    if (!rev) continue;
    const t = dayT(k), a = [s.a1 || 0, s.a2 || 0, s.a3 || 0, s.a4 || 0], n = a[0] + a[1] + a[2] + a[3];
    h.days.push({t, rev, neu: s.new || 0});
    h.rev += rev; h.neu += s.new || 0; h.active++;
    if (h.first == null) h.first = t;
    if (!h.best || rev > h.best.rev) h.best = {t, rev};
    if (n) { if (h.timedFrom == null) h.timedFrom = t; h.timed += n; h.ms += s.ms || 0; for (let i = 0; i < 4; i++) h.a[i] += a[i]; }
  }
  h.avgMs = h.timed ? h.ms / h.timed : 8000;
  const since = n => h.days.filter(d => d.t >= addDays(now, -(n - 1)));
  h.last7 = since(7).reduce((x, d) => x + d.rev, 0);
  h.last30 = since(30).reduce((x, d) => x + d.rev, 0);
  h.goalDays = since(30).filter(d => d.rev >= D.settings.dailyGoal).length;
  const w0 = weekStart(now), byWeek = new Map();
  for (const d of h.days) { const w = weekStart(d.t), e = byWeek.get(w) || {rev: 0, neu: 0}; e.rev += d.rev; e.neu += d.neu; byWeek.set(w, e); }
  h.weeks = [];
  for (let i = 11; i >= 0; i--) { const t = addDays(w0, -7 * i), e = byWeek.get(t) || {rev: 0, neu: 0}; h.weeks.push({t, rev: e.rev, neu: e.neu}); }
  h.nWeeks = h.first == null ? 0 : Math.round((w0 - weekStart(h.first)) / (7 * DAY)) + 1;
  h.perWeek = h.nWeeks ? Math.round(h.rev / h.nWeeks) : 0;
  return h;
}
// D.log keeps every study answer by card: [time in seconds, button 1 to 4, seconds taken].
// Button 0 marks where a word's progress was reset. Seconds are missing on the one answer
// carried over from before the log existed. Quick practice isn't logged: it never changes the schedule.
const ANSWER = ['Progress reset', 'Again', 'Hard', 'Good', 'Easy'];
const DIRNAME = {he: 'Hebrew to English', en: 'English to Hebrew'};
const DIRHELP = {he: 'You see the Hebrew and say what it means in English.', en: 'You see the English and say it in Hebrew.', both: 'Both: Hebrew to English first, then English to Hebrew once you know a word.'};
function logOf(keys) {
  const out = [];
  for (const k of keys) for (const e of D.log[k] || []) out.push({k, dir: k.split(':')[1], t: e[0] * 1000, g: e[1], s: e[2]});
  return out.reverse().sort((a, b) => b.t - a.t);
}
function whenText(t) {
  const now = Date.now(), d = new Date(t), days = Math.round((sod(now) - sod(t)) / DAY);
  const day = days === 0 ? 'Today' : days === 1 ? 'Yesterday' : shortDate(t) + (d.getFullYear() === new Date(now).getFullYear() ? '' : ' ' + d.getFullYear());
  return day + ' ' + d.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
}
const tookText = s => s ? (s >= 60 ? '1m or more' : s + 's') : '';
// Rough time for the cards waiting: a new word takes about three answers, a card being learned two.
function estimate(nn, nl, nr) {
  const m = Math.ceil((nn * 3 + nl * 2 + nr * 1.1) * history(Date.now()).avgMs / MIN);
  return m <= 1 ? 'about a minute' : 'about ' + m + ' min';
}
// How long the rest of the new words will take after today's, at the pace set in Settings.
function newLater(left) {
  if (left <= 0) return '';
  const n = pace(), days = Math.ceil(left / n);
  return `${left} more new word${left === 1 ? '' : 's'} after today, about ${days} day${days === 1 ? '' : 's'} at ${n} a day.`;
}
function pools(now) {
  const learn = [], rev = [], neu = [], end = addDays(now, 1);
  for (const w of selected()) for (const d of dirs()) {
    const k = w.id + ':' + d, c = D.cards[k];
    if (!c) {
      if (d === 'en' && D.filters.dir === 'both') { const h = D.cards[w.id + ':he']; if (!h || h.s !== 2) continue; }
      neu.push(k);
    } else if (c.s === 1 || c.s === 3) learn.push(k);
    else if (c.due < end) rev.push(k);
  }
  const ord = k => { const w = BY_ID.get(k.split(':')[0]); return Math.min(...w.src.map(s => NEW_ORDER[s] == null ? 3 : NEW_ORDER[s])); };
  neu.sort((a, b) => ord(a) - ord(b));
  return {learn, rev, neu, neuAll: neu.length};
}

/* ------------------------------------------------------------ study session */
let S = null;
function startSession(mode, opts) {
  const now = Date.now();
  if (mode === 'cram') {
    let ws = selected();
    if (opts && opts.hard) ws = WORDS.filter(w => !w.off && isHard(w));
    const q = shuffle(ws.slice()).slice(0, opts && opts.hard ? 50 : 20).map(w => w.id + ':' + (D.filters.dir === 'both' ? (Math.random() < 0.5 ? 'he' : 'en') : D.filters.dir));
    S = {mode, q, total: q.length, missed: new Set(), right: 0, cur: null, rev: false, hist: []};
  } else {
    const p = pools(now);
    S = {mode: 'srs', learn: p.learn, rev: shuffle(p.rev), neu: p.neu.slice(0, newLeft()), cur: null, rev2: false, prev: null, hist: [], done: 0};
  }
  $('#study').hidden = false; $('#tabs').hidden = true; document.body.style.overflow = 'hidden';
  nextCard();
}
function endSession() {
  S = null; $('#study').hidden = true; $('#tabs').hidden = false; document.body.style.overflow = '';
  route();
}
function pick(now) {
  S.learn.sort((a, b) => D.cards[a].due - D.cards[b].due);
  if (S.learn.length && D.cards[S.learn[0]].due <= now) return S.learn.shift();
  // New words lead, taking turns with due reviews, so a short session still gets through both.
  if (S.neu.length && (S.lastRev !== false || !S.rev.length)) { S.lastRev = false; return S.neu.shift(); }
  if (S.rev.length) { S.lastRev = true; return S.rev.shift(); }
  if (S.learn.length && D.cards[S.learn[0]].due <= now + AHEAD) return S.learn.shift();
  return null;
}
function nextCard() {
  if (S.mode === 'cram') { S.cur = S.q.length ? S.q[0] : null; S.rev = false; renderStudy(); return; }
  S.cur = pick(Date.now()); S.rev2 = false; S.prev = null; S.shown = Date.now(); renderStudy();
}
function reveal() {
  if (!S || !S.cur) return;
  if (S.mode === 'cram') { if (S.rev) return; S.rev = true; }
  else {
    if (S.rev2) return;
    const now = Date.now(), c = D.cards[S.cur];
    S.prev = [1, 2, 3, 4].map(g => SCHED.next(c, g, now, D.settings.keep, D.log[S.cur]));
    S.rev2 = true;
  }
  const w = BY_ID.get(S.cur.split(':')[0]);
  if (D.settings.autoplay) play(w, 1);
  renderStudy();
}
function grade(g) {
  if (!S || !S.cur) return;
  if (S.mode === 'cram') {
    if (!S.rev) return;
    const k = S.q.shift();
    if (g >= 3) { if (!S.missed.has(k)) S.right++; }
    else { S.missed.add(k); S.q.splice(Math.min(3, S.q.length), 0, k); }
    nextCard(); return;
  }
  if (!S.rev2) return;
  const now = Date.now(), k = S.cur, old = D.cards[k], t = today(now);
  S.hist.push({k, old: old ? Object.assign({}, old) : null, day: ymd(now), t: Object.assign({}, t), learn: S.learn.slice(), rev: S.rev.slice(), neu: S.neu.slice(), lastRev: S.lastRev, done: S.done});
  if (S.hist.length > 30) S.hist.shift();
  const c = SCHED.next(old, g, now, D.settings.keep, D.log[k]), ms = Math.min(MIN, Math.max(0, now - (S.shown || now)));
  D.cards[k] = c;
  (D.log[k] = D.log[k] || []).push([Math.floor(now / 1000), g, Math.max(1, Math.round(ms / 1000))]);
  if (!old) t.new = (t.new || 0) + 1;
  t.rev = (t.rev || 0) + 1;
  t['a' + g] = (t['a' + g] || 0) + 1;
  t.ms = (t.ms || 0) + ms;
  if (c.s === 1 || c.s === 3) S.learn.push(k);
  S.done++;
  save(); nextCard();
}
function undo() {
  if (!S || S.mode !== 'srs' || !S.hist.length) return;
  const h = S.hist.pop();
  if (h.old) D.cards[h.k] = h.old; else delete D.cards[h.k];
  D.stats[h.day] = h.t;
  const past = D.log[h.k]; if (past) { past.pop(); if (!past.length) delete D.log[h.k]; }
  S.learn = h.learn; S.rev = h.rev; S.neu = h.neu; S.lastRev = h.lastRev; S.done = h.done;
  S.cur = h.k; S.rev2 = false; S.shown = Date.now(); save(); reveal();
}

function cardFront(w, dir) {
  if (dir === 'he') {
    return `<div class="he big" lang="he" dir="rtl">${esc(showHe(w.he, 'front'))}</div>
      <div style="margin-top:6px">${playBtn(w.id, 1)}</div>`;
  }
  let hint = w.pos ? w.pos : '';
  if (w.pair && w.pair.label === 'Feminine') hint += (hint ? ' · ' : '') + 'say the masculine form';
  if (w.pair && w.pair.label === 'To a woman') hint += (hint ? ' · ' : '') + 'to a man';
  return `<div class="en big">${esc(w.en)}</div>${hint ? `<div class="hint">${esc(hint)}</div>` : ''}`;
}
/* All forms of a word (masculine/feminine, singular/plural), shown under the answer.
   Only the card's own word is tested; the table is there to read. w.forms is
   {ms, fs, mp, fp}, each [Hebrew, pronunciation], made by tools/build_words.py. */
const FORM_ROWS = [['m', 'Masculine'], ['f', 'Feminine']], FORM_COLS = [['s', 'Singular'], ['p', 'Plural']];
// Compared with vowels: יָפֶה (m.) and יָפָה (f.) are spelled the same without them.
const inForms = (w, he) => !!(w.forms && Object.values(w.forms).some(f => f[0] === he));
function formsHtml(w, withSay) {
  const F = w.forms;
  if (!F) return '';
  const rows = FORM_ROWS.filter(([r]) => F[r + 's'] || F[r + 'p']);
  const cols = FORM_COLS.filter(([c]) => F['m' + c] || F['f' + c]);
  const cell = (f) => {
    if (!f) return '<td class="none">·</td>';
    const own = f[0] === w.he, pair = !own && w.pair && f[0] === w.pair.he;
    return `<td${own ? ' class="own"' : ''}><span class="he" lang="he" dir="rtl">${esc(showHe(f[0]))}</span>${pair ? playBtn(w.id, 2, 1) : ''}${withSay && f[1] ? `<small>${sayHtml(f[1])}</small>` : ''}</td>`;
  };
  return `<div class="forms"><div class="forms-h">All forms</div><table>
    ${cols.length > 1 ? `<thead><tr><td></td>${cols.map(([, n]) => `<th scope="col">${n}</th>`).join('')}</tr></thead>` : ''}
    <tbody>${rows.map(([r, n]) => `<tr><th scope="row">${cols.length > 1 ? n : `${n} ${cols[0][1].toLowerCase()}`}</th>${cols.map(([c]) => cell(F[r + c])).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function cardBack(w, dir) {
  const g = w.g === 'm' ? '<span class="g m">Masculine</span>' : w.g === 'f' ? '<span class="g f">Feminine</span>' : '';
  const meta = [];
  if (g) meta.push(g);
  // With a forms table, the feminine and plural are in the table instead.
  if (w.pair && !inForms(w, w.pair.he)) meta.push(`<span>${esc(w.pair.label)}: <span class="he" lang="he" dir="rtl">${esc(showHe(w.pair.he))}</span> ${D.settings.translit ? sayHtml(w.pair.tr) : ''} ${playBtn(w.id, 2, 1)}</span>`);
  if (w.inf) meta.push(`<span>Infinitive: <span class="he" lang="he" dir="rtl">${esc(showHe(w.inf.he))}</span> ${D.settings.translit ? sayHtml(w.inf.tr) : ''}</span>`);
  if (w.pl && !w.forms) meta.push(`<span>Plural: <span class="he" lang="he" dir="rtl">${esc(showHe(w.pl))}</span></span>`);
  const pairEn = w.pair && w.pair.en && w.pair.en !== w.en && w.pair.label === 'Feminine' ? ` <span class="hint">(f. ${esc(w.pair.en)})</span>` : '';
  return `<hr class="divider"><div class="reveal">
    ${dir === 'en' ? `<div class="ahe"><span class="he" lang="he" dir="rtl">${esc(showHe(w.he))}</span>${playBtn(w.id, 1)}</div>` : ''}
    ${D.settings.translit && w.tr ? `<div class="say">${sayHtml(w.tr)}</div>` : ''}
    ${dir === 'he' ? `<div class="ans">${esc(w.en)}${pairEn}</div>` : ''}
    ${meta.length ? `<div class="meta">${meta.join('')}</div>` : ''}
    ${w.note ? `<div class="note">${esc(w.note)}</div>` : ''}
    ${formsHtml(w, D.settings.translit)}
    <div class="srcs">${esc(w.src.map(s => SRC_NAME[s] || s).join(' · '))}</div></div>`;
}
const X_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const UNDO_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';

function renderStudy() {
  const el = $('#study');
  if (!S) { el.innerHTML = ''; return; }
  const now = Date.now();
  let bar, body, acts = '';
  if (S.mode === 'cram') {
    bar = `<div class="counts"><span class="cr">${S.right} of ${S.total} right first time</span></div>`;
  } else {
    const which = S.cur ? (D.cards[S.cur] ? (D.cards[S.cur].s === 2 ? 'r' : 'l') : 'n') : '';
    const nl = S.learn.length + (which === 'l' ? 1 : 0), nn = S.neu.length + (which === 'n' ? 1 : 0), nr = S.rev.length + (which === 'r' ? 1 : 0);
    bar = `<div class="counts" aria-label="${nn} new, ${nl} learning, ${nr} to review"><span class="cn">${which === 'n' ? '<u>' + nn + '</u>' : nn}</span><span class="cl">${which === 'l' ? '<u>' + nl + '</u>' : nl}</span><span class="cr">${which === 'r' ? '<u>' + nr + '</u>' : nr}</span></div>`;
  }
  if (!S.cur) {
    body = doneHtml(now);
  } else {
    const [id, dir] = S.cur.split(':');
    const w = BY_ID.get(id);
    if (!w) { (S.mode === 'cram' ? S.q.shift() : null); nextCard(); return; }
    const shown = S.mode === 'cram' ? S.rev : S.rev2;
    const c = D.cards[S.cur];
    const tag = S.mode === 'cram' ? (S.missed.has(S.cur) ? 'Second try' : '') : (!c ? 'New word' : c.s === 1 || c.s === 3 ? 'Learning' : '');
    body = `<div class="card ruled qcard"><div class="top"><span>${esc(CAT_NAME[w.cat] || 'Word')}</span><span class="tag">${esc(tag)}</span></div>
      <div class="qbody">${cardFront(w, dir)}${shown ? cardBack(w, dir) : ''}</div></div>`;
    if (!shown) acts = `<div class="acts one"><button class="grade show" data-act="reveal">Show answer</button></div>`;
    else if (S.mode === 'cram') acts = `<div class="acts two"><button class="grade again" data-grade="1"><b>Again</b></button><button class="grade good" data-grade="3"><b>Got it</b></button></div>`;
    else {
      const cls = ['again', '', 'good', ''];
      acts = `<div class="acts">${S.prev.map((p, i) => `<button class="grade ${cls[i]}" data-grade="${i + 1}"><b>${ANSWER[i + 1]}</b><small>${label(p, now)}</small></button>`).join('')}</div>`;
    }
    acts += `<p class="keys">${shown ? (S.mode === 'cram' ? '1 again · 3 or Space got it' : '1 again · 2 hard · 3 or Space good · 4 easy') : 'Space shows the answer'} · R replays audio</p>`;
  }
  el.innerHTML = `<div class="sw"><div class="sbar"><button class="icon" data-act="close" aria-label="Stop studying">${X_SVG}</button>${bar}
    ${S.mode === 'srs' ? `<button class="icon" data-act="undo" aria-label="Undo last answer" ${S.hist.length ? '' : 'disabled style="opacity:.35"'}>${UNDO_SVG}</button>` : '<span style="width:44px"></span>'}</div>${body}${acts}</div>`;
}
function doneHtml(now) {
  if (S.mode === 'cram') {
    const miss = [...S.missed].map(k => BY_ID.get(k.split(':')[0])).filter(Boolean);
    return `<div class="card done"><div class="top" style="margin:-26px -22px 18px"><span>Quick practice</span></div><h2>Round done</h2>
      <p>You knew ${S.right} of ${S.total} first time. This practice doesn't change your review schedule.</p>
      ${miss.length ? `<p>These took more than one go:</p><ul class="facts">${miss.map(w => `<li><span class="he" lang="he" dir="rtl">${esc(showHe(w.he))}</span> · ${esc(w.en)}</li>`).join('')}</ul>` : ''}
      <div class="row"><button class="btn pri" data-act="cram">Another round</button><button class="btn" data-act="close">Back</button></div></div>`;
  }
  const soon = S.learn.length ? Math.max(1, Math.round((Math.min(...S.learn.map(k => D.cards[k].due)) - now) / MIN)) : 0;
  const p = pools(now);
  return `<div class="card done"><div class="top" style="margin:-26px -22px 18px"><span>${S.done} card${S.done === 1 ? '' : 's'} this session</span></div>
    <h2>${soon ? 'Done for now' : 'All done for today'}</h2>
    <p>${soon ? `${S.learn.length} card${S.learn.length === 1 ? '' : 's'} you're still learning come back in about ${soon} minute${soon === 1 ? '' : 's'}.` : 'Nothing else is due today. Come back tomorrow for your next reviews.'}</p>
    <div class="row">${p.neuAll ? `<button class="btn pri" data-act="more">Learn 10 more new words</button>` : ''}<button class="btn" data-act="cram">Quick practice</button><button class="btn" data-act="close">Back</button></div></div>`;
}

/* ------------------------------------------------------------ views */
let VIEW = 'study', wq = '', wcat = '', wstat = '', wgrade = '', wsort = '', wlimit = 80, loglimit = 20;
function route() {
  const h = (location.hash || '').replace('#', '');
  VIEW = ['study', 'words', 'stats', 'inbox', 'options'].includes(h) ? h : 'study';
  for (const a of document.querySelectorAll('.tabs a')) a.setAttribute('aria-current', a.dataset.tab === VIEW ? 'page' : 'false');
  render();
}
function render() {
  const n = D.arrived.length, b = $('#badge');
  b.hidden = !n; b.textContent = n;
  const v = $('#view');
  hideTip();
  if (VIEW === 'words') v.innerHTML = wordsView();
  else if (VIEW === 'stats') v.innerHTML = statsView();
  else if (VIEW === 'inbox') v.innerHTML = inboxView();
  else if (VIEW === 'options') v.innerHTML = settingsView();
  else v.innerHTML = studyView();
}

function studyView() {
  const now = Date.now(), p = pools(now), t = today();
  const nl = p.learn.length, nr = p.rev.length, nn = Math.min(p.neu.length, newLeft());
  const sel = selected();
  let known = 0, rev = 0, lrn = 0;
  for (const w of sel) { const s = status(w)[0]; if (s === 'known') known++; else if (s === 'rev') rev++; else if (s === 'learn' || s === 'hard') lrn++; }
  const pct = x => sel.length ? (x / sel.length * 100).toFixed(1) + '%' : '0';
  const st = streak();
  const any = nl + nr + nn;
  const later = newLater(p.neu.length - nn);
  const hard = WORDS.filter(w => !w.off && isHard(w)).length;
  const sub = [st ? `${st}-day streak` : 'No streak yet', t.rev ? `${t.rev} card${t.rev === 1 ? '' : 's'} today` : 'Nothing studied today'].join(' · ');
  return `<div class="head"><div><h1>Hebrew</h1><p class="sub">${esc(sub)}</p></div></div>
  <div class="card today"><div class="top"><span>Today</span><span class="tag">${esc(new Date().toLocaleDateString('en-GB', {weekday: 'long', day: 'numeric', month: 'long'}))}</span></div>
    <div class="nums"><div class="num n"><b>${nn}</b><span>new</span></div><div class="num l"><b>${nl}</b><span>learning</span></div><div class="num"><b>${nr}</b><span>to review</span></div></div>
    <div class="bar" role="img" aria-label="${known} known, ${rev} reviewing, ${lrn} learning out of ${sel.length}"><i class="k" style="width:${pct(known)}"></i><i class="r" style="width:${pct(rev)}"></i><i class="lr" style="width:${pct(lrn)}"></i></div>
    <div class="legend"><span><i style="background:var(--m)"></i>${known} known</span><span><i style="background:color-mix(in srgb,var(--m) 45%,transparent)"></i>${rev} reviewing</span><span><i style="background:var(--rule)"></i>${lrn} learning</span><span>${sel.length - known - rev - lrn} not started</span></div>
    <div class="go">${any ? '' : `<p class="msg">${p.neuAll ? "You've learned today's new words. Nice work." : 'Nothing due in what you picked.'}</p>`}
      ${any ? `<button class="btn pri wide" data-act="start">Study now <small class="est">· ${esc(estimate(nn, nl, nr))}</small></button>` : (p.neuAll ? `<button class="btn pri wide" data-act="more">Learn 10 more new words</button>` : `<button class="btn pri wide" data-act="cram">Quick practice</button>`)}
      ${later ? `<p class="cnote">${esc(later)}</p>` : ''}</div></div>

  ${targetCard(now)}
  <section>${wordsChartCard(sel, now, 'The words you picked')}</section>

  <section><h2>What to study</h2>
    <div class="seg" role="group" aria-label="Direction">
      ${[['he', 'Hebrew to English'], ['en', 'English to Hebrew'], ['both', 'Both']].map(([k, n]) => `<button data-dir="${k}" aria-pressed="${D.filters.dir === k}">${n}</button>`).join('')}
    </div>
    <p class="sub dirhelp">${esc(DIRHELP[D.filters.dir] || '')}</p>
    <p class="label">Categories</p>
    <div class="chips" role="group" aria-label="Categories">${CATS.map(c => { const n = WORDS.filter(w => w.cat === c.id && !w.off && srcOn(w)).length; return n ? `<button class="chip" data-cat="${c.id}" aria-pressed="${catOn(c.id)}">${esc(c.name)} <small>${n}</small></button>` : ''; }).join('')}
      ${WORDS.some(w => !w.cat) ? `<button class="chip" data-cat="none" aria-pressed="${catOn('none')}">No category <small>${WORDS.filter(w => !w.cat).length}</small></button>` : ''}</div>
    <p class="label">Where the words came from</p>
    <div class="chips" role="group" aria-label="Sources">${SOURCES.map(s => { const n = WORDS.filter(w => w.src.includes(s.id) && !w.off).length; return n ? `<button class="chip" data-src="${s.id}" aria-pressed="${D.filters.srcs[s.id] !== false}">${esc(s.name)} <small>${n}</small></button>` : ''; }).join('')}</div>
    <p class="count">${sel.length} of ${WORDS.filter(w => !w.off).length} words picked · <button class="link" data-act="allcats">Pick all</button> <button class="link" data-act="nocats">Clear categories</button></p>
  </section>
  <section><h2>Extra practice</h2>
    <p class="sub" style="margin:-4px 0 12px">Drill without changing your review schedule.</p>
    <div class="row"><button class="btn" data-act="cram">20 random words</button>${hard ? `<button class="btn" data-act="hard">Hard words (${hard})</button>` : ''}</div>
  </section>`;
}

function wordsResults() {
  const q = bare(wq).toLowerCase().trim();
  let list = WORDS.filter(w => (!wcat || w.cat === wcat || (wcat === 'none' && !w.cat)) && (!wstat || status(w)[0] === wstat || (wstat === 'learn' && status(w)[0] === 'hard')));
  if (q) list = list.filter(w => bare(w.he).includes(q) || (w.pair && bare(w.pair.he).includes(q)) || w.en.toLowerCase().includes(q) || (w.tr || '').toLowerCase().includes(q));
  // The Words list grades each word on both directions, so progress shows whichever way it was studied.
  const now = Date.now(), gr = new Map(list.map(w => [w.id, wordGrade(w, now, ['he', 'en'])]));
  if (wgrade) list = list.filter(w => { const g = gr.get(w.id); return g && g.l === wgrade; });
  if (wsort) {
    // By grade, then by how long the gap between reviews has grown. Words without a grade go last either way.
    const up = wsort === 'weak' ? 1 : -1;
    list.sort((a, b) => { const x = gr.get(a.id), y = gr.get(b.id); return !x || !y ? (x ? -1 : y ? 1 : 0) : up * (pct100(x.r) - pct100(y.r) || x.gap - y.gap); });
  }
  const rows = list.slice(0, wlimit).map(w => { const [sc, sn] = status(w); return `<li><button class="wrow graded" data-word="${esc(w.id)}">${gradeMark(gr.get(w.id))}<span class="en">${esc(w.en)}</span><span class="he" lang="he" dir="rtl">${esc(showHe(w.he))}</span><span class="mt"><span class="pill ${sc}">${sn}</span>${esc(CAT_NAME[w.cat] || 'No category')} · ${esc(w.src.map(s => SRC_NAME[s] || s).join(', '))}</span></button></li>`; }).join('');
  return `<div class="card">${list.length ? `<ul class="list" id="wlist">${rows}</ul>` : '<div class="empty">No words match.</div>'}</div>
  ${list.length > wlimit ? `<button class="btn more" data-act="more-rows">Show ${Math.min(80, list.length - wlimit)} more of ${list.length - wlimit}</button>` : ''}`;
}
function wordsView() {
  return `<div class="head"><div><h1>Words</h1><p class="sub">${WORDS.length} words · ${WORDS.filter(w => status(w)[0] === 'known').length} known well · grades for both ways</p></div>
    <button class="btn pri small" data-act="add">+ Add a word</button></div>
  <div class="search"><input type="search" id="wq" placeholder="Search Hebrew or English" value="${esc(wq)}" aria-label="Search words" autocomplete="off">
    <div class="filters2"><select id="wcat" aria-label="Category"><option value="">All categories</option>${CATS.map(c => `<option value="${c.id}"${wcat === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="none"${wcat === 'none' ? ' selected' : ''}>No category</option></select>
    <select id="wstat" aria-label="Progress"><option value="">Any progress</option>${[['new', 'New'], ['learn', 'Learning'], ['hard', 'Hard'], ['rev', 'Reviewing'], ['known', 'Known'], ['off', 'Hidden']].map(([k, n]) => `<option value="${k}"${wstat === k ? ' selected' : ''}>${n}</option>`).join('')}</select>
    <select id="wgrade" aria-label="Grade"><option value="">Any grade</option>${GRADES.slice().reverse().map(l => `<option value="${l}"${wgrade === l ? ' selected' : ''}>Grade ${l}</option>`).join('')}</select>
    <select id="wsort" aria-label="Order">${[['', 'Usual order'], ['weak', 'Weakest first'], ['strong', 'Strongest first']].map(([k, n]) => `<option value="${k}"${wsort === k ? ' selected' : ''}>${n}</option>`).join('')}</select></div></div>
  <div id="wres">${wordsResults()}</div>`;
}

function inboxView() {
  const arr = D.arrived.map(id => BY_ID.get(id)).filter(Boolean);
  return `<div class="head"><div><h1>Inbox</h1><p class="sub">New words that arrive, from Duolingo or sent to you.</p></div></div>
  ${arr.length ? `<div class="card inbox"><div class="top"><span>Just arrived</span><span class="tag">${arr.length} new</span></div>
    <ul class="list">${arr.map(w => `<li><button class="wrow" data-word="${esc(w.id)}"><span class="en">${esc(w.en)}</span><span class="he" lang="he" dir="rtl">${esc(showHe(w.he))}</span><span class="mt">${esc(CAT_NAME[w.cat] || 'No category')} · ${esc(w.src.map(s => SRC_NAME[s] || s).join(', '))}</span></button></li>`).join('')}</ul>
    <div class="pbody"><button class="btn wide" data-act="clear-arrived">Mark all as seen</button></div></div>` : ''}
  <section class="card"><div class="top"><span>Sent to you</span></div><div class="empty">
    <h2>Nothing here yet</h2>
    <p>Once the shared word list is set up, your girlfriend gets her own page to send you words, with her own recording of each one. They'll show up here, and you can add them to your cards with one tap.</p></div></section>`;
}

/* ------------------------------------------------------------ charts */
// Column chart. items: {label, value, tip, cls ('hot' = needs work, 'neu' = not started), show (label the cap)}.
// Every column is a hover/focus target with the value in a tooltip; optional dashed goal line.
function colChart(name, items, opts) {
  opts = opts || {};
  const top = Math.max(1, ...items.map(i => i.value), opts.goal ? opts.goal * 1.15 : 0);
  const cols = items.map(i => {
    const h = i.value ? Math.max(1.5, i.value / top * 100) : 0, show = i.show !== false && i.value > 0;
    return `<div class="col" tabindex="0" data-tip="${esc(i.tip)}" data-tipv="${esc(fmtFull(i.value))}" aria-label="${esc(fmtFull(i.value) + ' ' + i.tip)}"><i class="${i.cls || ''}" style="height:${h.toFixed(2)}%">${show ? `<b>${fmtN(i.value)}</b>` : ''}</i></div>`;
  }).join('');
  const goal = opts.goal ? `<div class="goal" style="bottom:${(opts.goal / top * 100).toFixed(2)}%" aria-hidden="true"><span>${esc(opts.goalLabel)}</span></div>` : '';
  return `<div class="chart${opts.goal ? ' hasgoal' : ''}" role="group" aria-label="${esc(name)}"><div class="plot" style="grid-template-columns:repeat(${items.length},minmax(0,1fr))">${goal}${cols}</div>
    <div class="xl" aria-hidden="true" style="grid-template-columns:repeat(${items.length},minmax(0,1fr))">${items.map(i => `<span>${esc(i.label)}</span>`).join('')}</div></div>`;
}
const cardsWord = n => n === 1 ? 'card' : 'cards';
let CHART = 'grade';
function wordsChartCard(ws, now, title) {
  const s = summary(ws, now);
  let chart, note;
  if (CHART === 'grade') {
    chart = colChart('Cards by grade', [{label: 'New', value: s.neu, cls: 'neu', tip: `new ${cardsWord(s.neu)}, not studied yet`}]
      .concat(GRADES.map(g => ({label: g, value: s.g[g], cls: g === 'F' ? 'hot' : '', tip: `${cardsWord(s.g[g])} at grade ${g} (${pctOf(s.g[g], s.cards)}%)`}))));
    note = s.started ? 'Grade is your chance of remembering a card right now: A is 90% or more, then B 80%, C 70%, D 60%, E 50%. F is below 50%, or still learning.' : 'Grades show up once you start studying these words.';
  } else {
    chart = colChart('Cards by when they are due', [{label: 'New', value: s.neu, cls: 'neu', tip: `new ${cardsWord(s.neu)}, not studied yet`}]
      .concat(DUE.map(([k, n]) => ({label: n, value: s.due[k], cls: k === 'now' ? 'hot' : '', tip: `${cardsWord(s.due[k])} ${k === 'now' ? 'due now' : 'due in ' + {day: 'the next 24 hours', week: 'the next week', month: 'the next 30 days', later: '30 days or more'}[k]} (${pctOf(s.due[k], s.cards)}%)`}))));
    note = s.started ? `${fmtFull(s.due.now)} of ${fmtFull(s.cards)} ${cardsWord(s.cards)} due now (${pctOf(s.due.now, s.cards)}%).` : 'Due dates show up once you start studying these words.';
  }
  return `<div class="card"><div class="top"><span>${esc(title)}</span><span class="tag">${esc(gradeText(s))}</span></div><div class="pbody">
    <div class="seg in" role="group" aria-label="Chart">${[['grade', 'Grade'], ['due', 'When due']].map(([k, n]) => `<button data-chart="${k}" aria-pressed="${CHART === k}">${n}</button>`).join('')}</div>
    ${chart}<p class="cnote">${esc(note)}</p></div></div>`;
}
const tile = (label, value, sub, wide) => `<div class="tile${wide ? ' wide' : ''}"><span>${esc(label)}</span><b>${esc(value)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;

function statsView() {
  const now = Date.now(), h = history(now), t = today(), goal = D.settings.dailyGoal;
  const all = WORDS.filter(w => !w.off), s = summary(all, now);
  const mode = {he: 'Hebrew first cards', en: 'English first cards', both: 'Cards both ways'}[D.filters.dir] || '';

  const overview = `<div class="card"><div class="top"><span>All your words</span><span class="tag">${esc(mode)}</span></div><div class="pbody"><div class="tiles">
    ${tile('Words', fmtFull(all.length))}${tile('Cards started', fmtFull(s.started), 'of ' + fmtFull(s.cards))}
    ${tile('Due now', fmtFull(s.due.now))}${tile('Overall grade', s.score == null ? 'None yet' : gradeText(s))}</div></div></div>`;

  const ok = h.a[2] + h.a[3];
  const answers = `<section class="card"><div class="top"><span>How you answered</span></div><div class="pbody">
    <div class="tiles">${tile('Reviews', fmtFull(h.rev))}${tile('Time spent', h.timed ? fmtDur(h.ms) : 'Not yet')}
    ${tile('Success rate', h.timed ? pctOf(ok, h.timed) + '%' : 'Not yet', 'Good or Easy')}${tile('Average per card', h.timed ? fmtDur(h.avgMs) : 'Not yet')}</div>
    ${h.timed ? colChart('Answers by button', ANSWER.slice(1).map((n, i) => ({label: n, value: h.a[i], cls: i ? '' : 'hot', tip: `answered ${n} (${pctOf(h.a[i], h.timed)}%)`}))) : ''}
    <p class="cnote">${h.timed ? (h.timed < h.rev ? `Answers and time are counted from ${shortDate(h.timedFrom)}. Before that the app only kept daily totals and each card's latest answer.` : 'Success rate counts Good and Easy as remembered.') : 'Your answers and time show up here after your next study session.'}</p></div></section>`;

  const wk = h.weeks, cur = wk[wk.length - 1], best = Math.max(...wk.map(w => w.rev));
  const weekly = `<section class="card"><div class="top"><span>Reviews by week</span><span class="tag">Goal ${fmtFull(goal * 7)} a week</span></div><div class="pbody">
    <div class="tiles">${tile('This week', fmtFull(cur.rev), 'of ' + fmtFull(goal * 7))}${tile('Per week', fmtFull(h.perWeek), h.first == null ? 'average' : 'average since ' + shortDate(h.first))}
    ${tile('Last 7 days', fmtFull(h.last7))}${tile('Last 30 days', fmtFull(h.last30))}</div>
    ${colChart('Reviews per week, last 12 weeks', wk.map((w, i) => ({label: (wk.length - 1 - i) % 3 === 0 ? shortDate(w.t) : '', value: w.rev, show: i === wk.length - 1 || (w.rev === best && best > 0), tip: `reviews, week of ${shortDate(w.t)}${w.neu ? ` (${fmtFull(w.neu)} new)` : ''}`})), {goal: goal * 7, goalLabel: 'Goal ' + fmtFull(goal * 7)})}
    <details class="tview"><summary>Show as a table</summary><table><thead><tr><th scope="col">Week of</th><th scope="col">New words</th><th scope="col">All reviews</th></tr></thead>
      <tbody>${wk.slice().reverse().map(w => `<tr><td>${esc(shortDate(w.t))}</td><td>${fmtFull(w.neu)}</td><td>${fmtFull(w.rev)}</td></tr>`).join('')}</tbody></table></details></div></section>`;

  const st = streak();
  const momentum = `<section class="card"><div class="top"><span>Keeping it going</span><span class="tag">Goal ${fmtFull(goal)} a day</span></div><div class="pbody"><div class="tiles">
    ${tile('Today', fmtFull(t.rev || 0), 'of ' + fmtFull(goal) + ' reviews')}${tile('Streak', fmtFull(st), st === 1 ? 'day' : 'days in a row')}
    ${tile('Goal met', fmtFull(h.goalDays), 'of the last 30 days')}${tile('Days studied', fmtFull(h.active), 'in total')}
    ${tile('Best day', h.best ? fmtFull(h.best.rev) : '0', h.best ? 'reviews on ' + new Date(h.best.t).toLocaleDateString('en-GB', {day: 'numeric', month: 'long', year: 'numeric'}) : '', true)}</div></div></section>`;

  const groups = CATS.map(c => ({name: c.name, ws: all.filter(w => w.cat === c.id)}));
  if (all.some(w => !w.cat)) groups.push({name: 'No category', ws: all.filter(w => !w.cat)});
  const rows = groups.filter(g => g.ws.length).map(g => Object.assign(g, {s: summary(g.ws, now)}))
    .sort((a, b) => (b.s.due.now - a.s.due.now) || ((a.s.score == null ? 2 : a.s.score) - (b.s.score == null ? 2 : b.s.score)));
  const part = (n, of, cls) => n ? `<i class="${cls}" style="flex:${n} 1 0"></i>` : '';
  const cats = `<section class="card"><div class="top"><span>By category</span></div>
    <div class="legend in"><span><i style="background:var(--bar)"></i>Not due yet</span><span><i style="background:var(--barhot)"></i>Due now</span><span><i style="background:var(--barnew)"></i>New</span></div>
    <ul class="list">${rows.map(g => { const x = g.s, later = x.started - x.due.now; return `<li class="crow"><div><span>${esc(g.name)}</span><small>${g.ws.length} word${g.ws.length === 1 ? '' : 's'} · ${x.due.now ? fmtFull(x.due.now) + ' due now' : 'nothing due'}</small></div>
      <span class="pill ${gradeCls(x)}">${esc(gradeText(x))}</span>
      <div class="mini" role="img" aria-label="${esc(`${later} not due yet, ${x.due.now} due now, ${x.neu} new`)}">${part(later, x.cards, 'k')}${part(x.due.now, x.cards, 'hot')}${part(x.neu, x.cards, 'neu')}</div></li>`; }).join('')}</ul></section>`;

  const recent = logOf(Object.keys(D.log).filter(k => BY_ID.has(k.split(':')[0]))).filter(e => e.g);
  const answersLog = `<section class="card"><div class="top"><span>Recent answers</span>${recent.length ? `<span class="tag">${fmtFull(recent.length)} saved</span>` : ''}</div>
    ${recent.length ? `<ul class="list">${recent.slice(0, loglimit).map(e => { const w = BY_ID.get(e.k.split(':')[0]); return `<li><button class="wrow" data-word="${esc(w.id)}"><span class="en">${esc(w.en)}</span><span class="he" lang="he" dir="rtl">${esc(showHe(w.he))}</span><span class="mt"><span class="pill ${e.g === 1 ? 'hard' : ''}">${ANSWER[e.g]}</span>${esc([whenText(e.t), DIRNAME[e.dir], tookText(e.s)].filter(Boolean).join(' · '))}</span></button></li>`; }).join('')}</ul>` : ''}
    <div class="pbody">${recent.length > loglimit ? `<button class="btn wide" data-act="more-log">Show ${Math.min(50, recent.length - loglimit)} more</button>` : ''}
    <p class="cnote">${recent.length ? "Every answer you give while studying is saved here. Quick practice isn't, because it doesn't change your schedule." + (recent.length < h.rev ? " From before this list existed there's only each card's latest answer." : '') : 'Your answers show up here after your next study session.'}</p></div></section>`;

  return `<div class="head"><div><h1>Stats</h1><p class="sub">${h.first == null ? 'Nothing studied yet' : `Studying since ${new Date(h.first).toLocaleDateString('en-GB', {day: 'numeric', month: 'long', year: 'numeric'})}`}</p></div></div>
  ${overview}${answers}${weekly}${momentum}${cats}${answersLog}`;
}

function settingsView() {
  const s = D.settings, tn = targetNow(Date.now()), tgt = tn && tn.state === 'on' ? tn : null;
  const fromAlgo = Object.keys(D.cards).filter(k => D.cards[k].algo && BY_ID.has(k.split(':')[0])).length;
  const bySrc = SOURCES.map(x => [x.name, WORDS.filter(w => w.src.includes(x.id)).length]).filter(x => x[1]);
  return `<div class="head"><div><h1>Settings</h1><p class="sub">Saved on this device.</p></div></div>
  <div class="card"><div class="top"><span>Studying</span></div><div class="pbody">
    <label class="toggle"><span>New words per day<small>${tgt ? `Your study target sets this: ${tgt.plan.pace} a day now.` : 'They come first, taking turns with reviews. More a day also means more reviews later.'}</small></span>
      <select id="s-new"${tgt ? ' disabled' : ''}>${[5, 10, 15, 20, 30, 50].map(n => `<option${s.newPerDay === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
    <div class="toggle"><span>Study target<small>${s.target ? `${s.target.pct}% of your words by ${esc(longDate(dayT(s.target.date)))}.` : 'Pick a finish date and get a daily amount.'}</small></span><button class="btn" data-act="target">${s.target ? 'Change' : 'Set'}</button></div>
    <label class="toggle"><span>How well to remember<small>Words come back when your chance of knowing them drops to ${s.keep}%. Higher means more reviews.</small></span>
      <select id="s-keep">${KEEP.map(([n, name]) => `<option value="${n}"${s.keep === n ? ' selected' : ''}>${name}</option>`).join('')}</select></label>
    <label class="toggle"><span>Daily goal<small>Reviews a day. Stats counts the days you reach it.</small></span>
      <select id="s-goal">${[10, 20, 30, 50, 100].map(n => `<option${s.dailyGoal === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="toggle"><span>Vowel marks<small>Real Hebrew is usually written without them.</small></span>
      <select id="s-vow"><option value="always"${s.vowels === 'always' ? ' selected' : ''}>Always</option><option value="answer"${s.vowels === 'answer' ? ' selected' : ''}>Only on the answer</option><option value="never"${s.vowels === 'never' ? ' selected' : ''}>Never</option></select></label>
    <label class="toggle"><span>Show pronunciation<small>Stressed syllable in bold.</small></span><input type="checkbox" id="s-tr"${s.translit ? ' checked' : ''}></label>
    <label class="toggle"><span>Play the word when the answer shows</span><input type="checkbox" id="s-au"${s.autoplay ? ' checked' : ''}></label>
  </div></div>
  ${syncCard()}
  <section class="card"><div class="top"><span>Backup</span></div><div class="pbody">
    <p style="margin:0 0 12px;color:var(--muted)">Your progress is saved on this device${sync && sync.status().signedIn ? ', and online while sync is on' : ''}. Copy a backup now and then, and paste it here to restore.${sync && sync.status().signedIn ? ' A restored backup is combined with your synced progress, not swapped for it.' : ''}</p>
    <div class="row"><button class="btn" data-act="copy-backup">Copy backup</button><button class="btn" data-act="restore">Restore from backup</button></div>
  </div></section>
  <section class="card"><div class="top"><span>AlgoApp progress</span></div><div class="pbody">
    <p style="margin:0 0 12px;color:var(--muted)">${fromAlgo ? `${fromAlgo} word${fromAlgo === 1 ? '' : 's'} started from your AlgoApp progress.` : "Choose your AlgoApp progress file, and words you haven't started here will carry on from where AlgoApp left off."}</p>
    <button class="btn wide" data-act="import">${fromAlgo ? 'Choose another file' : 'Choose file'}</button><input type="file" id="s-import" aria-label="AlgoApp progress file" hidden>
  </div></section>
  <section class="card"><div class="top"><span>About your words</span></div><div class="pbody">
    <ul class="facts">${bySrc.map(([n, c]) => `<li>${esc(n)}: ${c} word${c === 1 ? '' : 's'}</li>`).join('')}<li>Word list updated ${esc(window.HEBREW_BUILT || '')}</li><li>Voice: Carmit (Apple), until better voices are added</li></ul>
    <button class="btn danger" data-act="reset-all">Reset all progress</button>
  </div></section>`;
}

function syncWhen(t) {
  const d = new Date(t), time = d.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
  return ymd(t) === ymd(Date.now()) ? 'at ' + time : 'on ' + d.toLocaleDateString('en-GB', {day: 'numeric', month: 'long'}) + ' at ' + time;
}
function syncCard() {
  if (!sync) return '';
  const s = sync.status(), err = `<p id="y-err" class="tag"${s.error ? '' : ' hidden'}>${esc(s.error)}</p>`;
  let body;
  if (s.signedIn) {
    body = `<p style="margin:0 0 12px;color:var(--muted)">Signed in as <b>${esc(s.email)}</b>. Your progress, the words you've added and your settings are the same on every device you sign in on. ${s.busy ? 'Syncing now.' : s.last ? 'Last synced ' + syncWhen(s.last) + '.' : ''}</p>${err}
    <div class="row"><button class="btn" data-act="sync-now"${s.busy ? ' disabled' : ''}>Sync now</button><button class="btn" data-act="sync-out">Sign out</button></div>`;
  } else {
    body = `<p style="margin:0 0 12px;color:var(--muted)">Sign in to keep your progress the same on your phone, the home screen app and your laptop. Everything on this device is kept and combined with what's online. The first time, tap Create account.</p>
    <label class="field"><span>Email</span><input type="email" id="y-email" autocomplete="username" placeholder="you@example.com"></label>
    <label class="field"><span>Password</span><input type="password" id="y-pass" autocomplete="current-password" placeholder="At least 8 characters"></label>${err}
    <div class="row"><button class="btn pri" data-act="sync-in">Sign in</button><button class="btn" data-act="sync-new">Create account</button></div>`;
  }
  return `<section class="card" id="sync-card"><div class="top"><span>Sync between devices</span>${s.signedIn ? '<span class="tag">On</span>' : ''}</div><div class="pbody">${body}</div></section>`;
}
function syncError(msg) { const e = $('#y-err'); if (e) { e.textContent = msg; e.hidden = false; } }
function syncChanged() {
  const card = $('#sync-card'), a = document.activeElement;
  if (card && !(a && card.contains(a) && a.tagName === 'INPUT')) card.outerHTML = syncCard();
}

/* ------------------------------------------------------------ sheets */
function openSheet(html) { const s = $('#sheet'); s.innerHTML = `<div class="card panel" role="dialog" aria-modal="true">${html}</div>`; s.hidden = false; const f = s.querySelector('input,select,textarea,button'); if (f) f.focus({preventScroll: true}); }
function closeSheet() { $('#sheet').hidden = true; $('#sheet').innerHTML = ''; }
const catSelect = (id, v) => `<select id="${id}">${CATS.map(c => `<option value="${c.id}"${v === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}<option value=""${!v ? ' selected' : ''}>No category</option></select>`;

function wordSheet(id) {
  const w = BY_ID.get(id); if (!w) return;
  const facts = [];
  if (w.g) facts.push(w.g === 'm' ? 'Masculine' : 'Feminine');
  if (w.pair && !inForms(w, w.pair.he)) facts.push(`${esc(w.pair.label)}: <span class="he" lang="he" dir="rtl">${esc(w.pair.he)}</span> ${sayHtml(w.pair.tr)} ${playBtn(w.id, 2, 1)}`);
  if (w.inf) facts.push(`Infinitive: <span class="he" lang="he" dir="rtl">${esc(w.inf.he)}</span> ${sayHtml(w.inf.tr)}`);
  if (w.pl && !w.forms) facts.push(`Plural: <span class="he" lang="he" dir="rtl">${esc(w.pl)}</span>`);
  if (w.forms) facts.push(formsHtml(w, true));
  facts.push('From: ' + esc(w.src.map(s => SRC_NAME[s] || s).join(', ')));
  const now = Date.now();
  let lost = 0;
  for (const d of ['he', 'en']) {
    const k = w.id + ':' + d, c = D.cards[k]; if (!c) continue;
    const r = recall(k, now), l = letter(r), L = D.log[k] || [], kept = L.length - 1 - L.map(e => e[1]).lastIndexOf(0); // answers since the last reset
    lost += Math.max(0, c.reps - kept);
    const when = c.due <= now ? 'due now' : c.s === 2 ? 'next on ' + shortDate(c.due) : 'still learning';
    facts.push(`${w.off ? '' : `<span class="pill ${letterCls(l)}">${c.s === 2 ? pct100(r) + '% ' : ''}${l}</span>`}${DIRNAME[d]}: seen ${c.reps} time${c.reps === 1 ? '' : 's'}, forgot ${c.lapses}, ${when}${c.algo ? `. In AlgoApp: seen ${c.algo[4]} time${c.algo[4] === 1 ? '' : 's'}, forgot ${c.algo[5]}` : ''}`);
  }
  const past = logOf([w.id + ':he', w.id + ':en']);
  const log = past.length ? `<details class="tview"><summary>Past answers (${past.filter(e => e.g).length})</summary><table><thead><tr><th scope="col">When</th><th scope="col">Card</th><th scope="col">Answer</th><th scope="col">Time</th></tr></thead>
    <tbody>${past.map(e => `<tr><td>${esc(whenText(e.t))}</td><td>${DIRNAME[e.dir]}</td><td>${ANSWER[e.g]}</td><td>${tookText(e.s)}</td></tr>`).join('')}</tbody></table>
    ${lost ? `<p class="cnote">${lost} earlier answer${lost === 1 ? " wasn't" : "s weren't"} saved one by one.</p>` : ''}</details>` : '';
  const mine = w.src.includes('mine') || w.src.includes('inbox');
  openSheet(`<div class="top"><span>${esc(CAT_NAME[w.cat] || 'Word')}</span><button class="link" style="color:var(--muted)" data-act="close-sheet">Close</button></div><div class="pbody">
    <div class="prow"><span class="he" lang="he" dir="rtl">${esc(w.he)}</span>${playBtn(w.id, 1)}</div>
    <ul class="facts">${facts.map(f => `<li>${f}</li>`).join('')}</ul>${log}
    <label class="field"><span>English</span><input type="text" id="e-en" value="${esc(w.en)}"></label>
    <label class="field"><span>Pronunciation</span><input type="text" id="e-tr" value="${esc(w.tr || '')}" placeholder="e.g. sha-LOM, stressed syllable in capitals"></label>
    <label class="field"><span>Category</span>${catSelect('e-cat', w.cat)}</label>
    <label class="field"><span>Note</span><textarea id="e-note" rows="2">${esc(w.note || '')}</textarea></label>
    <div class="row"><button class="btn pri" data-act="save-word" data-id="${esc(w.id)}">Save</button><button class="btn" data-act="toggle-off" data-id="${esc(w.id)}">${w.off ? 'Show in study' : 'Hide from study'}</button></div>
    <div class="row" style="margin-top:10px"><button class="btn danger" data-act="reset-word" data-id="${esc(w.id)}">Reset progress</button>${mine ? `<button class="btn danger" data-act="delete-word" data-id="${esc(w.id)}">Delete word</button>` : ''}</div>
  </div>`);
}
function addSheet() {
  openSheet(`<div class="top"><span>Add a word</span><button class="link" style="color:var(--muted)" data-act="close-sheet">Close</button></div><div class="pbody">
    <label class="field"><span>Hebrew</span><input type="text" id="a-he" dir="rtl" lang="he" placeholder="שָׁלוֹם" autocomplete="off"></label>
    <label class="field"><span>English</span><input type="text" id="a-en" placeholder="hello, peace" autocomplete="off"></label>
    <label class="field"><span>Pronunciation (optional)</span><input type="text" id="a-tr" placeholder="sha-LOM" autocomplete="off"></label>
    <label class="field"><span>Category</span>${catSelect('a-cat', 'phrases')}</label>
    <label class="field"><span>Gender</span><select id="a-g"><option value="">Not a noun / not sure</option><option value="m">Masculine</option><option value="f">Feminine</option></select></label>
    <label class="field"><span>Note (optional)</span><textarea id="a-note" rows="2"></textarea></label>
    <p id="a-err" class="tag" hidden></p>
    <button class="btn pri wide" data-act="add-save">Add word</button></div>`);
}
function confirmSheet(title, text, act, id) {
  openSheet(`<div class="top"><span>${esc(title)}</span></div><div class="pbody"><p style="margin:0 0 16px">${esc(text)}</p>
    <div class="row"><button class="btn danger" data-act="${act}" data-id="${esc(id || '')}" data-confirmed="1">Yes, ${esc(title.toLowerCase())}</button><button class="btn" data-act="close-sheet">Cancel</button></div></div>`);
}
function restoreSheet() {
  openSheet(`<div class="top"><span>Restore from backup</span><button class="link" style="color:var(--muted)" data-act="close-sheet">Close</button></div><div class="pbody">
    <label class="field"><span>Paste the backup text</span><textarea id="r-text" rows="6"></textarea></label>
    <p id="r-err" class="tag" hidden></p>
    <button class="btn pri wide" data-act="restore-go">Restore</button></div>`);
}
const sheetTop = title => `<div class="top"><span>${title}</span><button class="link" style="color:var(--muted)" data-act="close-sheet">Close</button></div>`;
// Adds the progress as soon as the file is read, with no second button to miss, then says what happened.
// It never touches a card already studied here, so choosing the file again is harmless.
function importNow(p) {
  if (p.n) { Object.assign(D.cards, p.add); save(); refreshWords(); render(); }
  // Read back what was actually saved, so the message can't claim more than the device kept.
  let kept = 0;
  try { const v = JSON.parse((store && store.getItem(KEY)) || 'null'); kept = v && v.cards ? Object.keys(v.cards).filter(k => v.cards[k] && v.cards[k].algo).length : 0; } catch (e) { kept = 0; }
  const w = (n, one, many) => `<b>${n}</b> word${n === 1 ? ' ' + one : 's ' + many}`, later = p.n - p.due, facts = [];
  if (p.n) facts.push(`${w(p.n, 'was', 'were')} added from your AlgoApp progress, as ${DIRNAME[p.dir]} cards`);
  if (p.due) facts.push(`${w(p.due, 'is', 'are')} due now${later ? `, the other ${later} later` : ''}`);
  if (p.kept) facts.push(`${w(p.kept, 'already has progress here, so it stays as it is', 'already have progress here, so they stay as they are')}`);
  if (p.skipped) facts.push(`${w(p.skipped, "in the file couldn't be used", "in the file couldn't be used")}`);
  facts.push(store ? `Saved on this device: <b>${kept}</b> word${kept === 1 ? '' : 's'} with AlgoApp progress` : "This browser can't save, so the progress will be lost when the app closes");
  const switchRow = p.n && !dirs().includes(p.dir)
    ? `<p style="margin:0 0 12px">You're studying ${DIRNAME[D.filters.dir]}, so these cards come up once you switch. Their grades already show in Words.</p>
      <div class="row"><button class="btn pri" data-act="import-dir" data-id="${p.dir}">Study ${DIRNAME[p.dir]}</button><button class="btn" data-act="import-dir" data-id="both">Study both</button><button class="btn" data-act="close-sheet">Not now</button></div>`
    : '<div class="row"><button class="btn pri" data-act="close-sheet">Done</button></div>';
  openSheet(`${sheetTop(p.n ? 'AlgoApp progress added' : 'AlgoApp progress')}<div class="pbody">${p.n ? '' : '<p style="margin:0 0 12px">There was nothing new to add.</p>'}
    <ul class="facts">${facts.map(f => `<li>${f}</li>`).join('')}</ul>${switchRow}</div>`);
}
let toastT = null;
function toast(msg) {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600);
}
const val = id => { const e = document.getElementById(id); return e ? e.value.trim() : ''; };

/* ------------------------------------------------------------ events */
document.addEventListener('click', e => {
  const b = e.target.closest('button,[data-word]'); if (!b) return;
  if (b.dataset.play) { e.stopPropagation(); play(BY_ID.get(b.dataset.play), +b.dataset.which); return; }
  if (b.dataset.grade) { grade(+b.dataset.grade); return; }
  if (b.dataset.dir) { D.filters.dir = b.dataset.dir; save(); render(); return; }
  if (b.dataset.cat) { const k = b.dataset.cat; D.filters.cats[k] = !catOn(k); save(); render(); return; }
  if (b.dataset.src) { const k = b.dataset.src; D.filters.srcs[k] = D.filters.srcs[k] === false; save(); render(); return; }
  if (b.dataset.chart) { CHART = b.dataset.chart; render(); return; }
  if (b.dataset.word) { wordSheet(b.dataset.word); return; }
  const id = b.dataset.id, ok = b.dataset.confirmed;
  switch (b.dataset.act) {
    case 'start': startSession('srs'); break;
    case 'cram': startSession('cram'); break;
    case 'hard': startSession('cram', {hard: true}); break;
    case 'more': today().extra = (today().extra || 0) + 10; save(); startSession('srs'); break;
    case 'reveal': reveal(); break;
    case 'close': endSession(); break;
    case 'undo': undo(); break;
    case 'allcats': D.filters.cats = {}; save(); render(); break;
    case 'nocats': for (const c of CATS) D.filters.cats[c.id] = false; D.filters.cats.none = false; save(); render(); break;
    case 'more-rows': wlimit += 80; render(); break;
    case 'more-log': loglimit += 50; render(); break;
    case 'add': addSheet(); break;
    case 'close-sheet': closeSheet(); break;
    case 'add-save': {
      const he = val('a-he'), en = val('a-en');
      const err = $('#a-err');
      if (!he || !en) { err.textContent = 'Fill in the Hebrew and the English.'; err.hidden = false; return; }
      if (!/[א-ת]/.test(he)) { err.textContent = 'The Hebrew box needs Hebrew letters.'; err.hidden = false; return; }
      const dup = WORDS.find(w => bare(w.he) === bare(he));
      if (dup && !b.dataset.force) { err.textContent = `You already have ${dup.he} (${dup.en}). Tap Add word again to add it anyway.`; err.hidden = false; b.dataset.force = '1'; return; }
      D.added.push({id: 'u' + Date.now().toString(36), he, en, tr: val('a-tr'), cat: val('a-cat'), g: val('a-g'), pos: '', note: val('a-note'), src: ['mine'], at: Date.now()});
      save(); refreshWords(); closeSheet(); render(); toast('Added. It will come up as a new word.');
      break;
    }
    case 'save-word': {
      const ed = Object.assign({}, D.edits[id] || {}, {en: val('e-en') || BY_ID.get(id).en, tr: val('e-tr'), cat: val('e-cat'), note: val('e-note'), at: Date.now()});
      const ai = D.added.findIndex(w => w.id === id);
      if (ai >= 0) Object.assign(D.added[ai], ed); else D.edits[id] = ed;
      save(); refreshWords(); closeSheet(); render(); toast('Saved.');
      break;
    }
    case 'toggle-off': {
      const w = BY_ID.get(id), off = !w.off;
      const ai = D.added.findIndex(x => x.id === id);
      if (ai >= 0) Object.assign(D.added[ai], {off, at: Date.now()}); else D.edits[id] = Object.assign({}, D.edits[id] || {}, {off, at: Date.now()});
      save(); refreshWords(); closeSheet(); render(); toast(off ? 'Hidden from study.' : 'Back in study.');
      break;
    }
    case 'reset-word':
      if (!ok) { confirmSheet('Reset progress', 'This word will start again as a new word. Its past answers stay in the list.', 'reset-word', id); break; }
      for (const k of [id + ':he', id + ':en']) if (D.cards[k]) { delete D.cards[k]; (D.log[k] = D.log[k] || []).push([Math.floor(Date.now() / 1000), 0]); }
      save(); closeSheet(); render(); toast('Progress reset.');
      break;
    case 'delete-word':
      if (!ok) { confirmSheet('Delete word', 'This removes the word and its progress from this device.', 'delete-word', id); break; }
      D.gone[id] = Date.now(); D.added = D.added.filter(w => w.id !== id); for (const k of [id + ':he', id + ':en']) { delete D.cards[k]; delete D.log[k]; } D.arrived = D.arrived.filter(x => x !== id);
      save(); refreshWords(); closeSheet(); render(); toast('Deleted.');
      break;
    case 'clear-arrived': D.arrived = []; save(); render(); break;
    case 'sync-in': case 'sync-new': {
      const email = val('y-email'), pass = ($('#y-pass') || {}).value || '', isNew = b.dataset.act === 'sync-new';
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { syncError('Type your email address.'); break; }
      if (pass.length < 8) { syncError(isNew ? 'Choose a password of at least 8 characters.' : 'Type your password.'); break; }
      b.disabled = true;
      sync.signIn(email, pass, isNew).then(() => { render(); toast('Signed in. Your progress now syncs.'); }, x => {
        b.disabled = false;
        const c = x.code || '';
        syncError(c === 'invalid_credentials' ? "That email and password don't match. If this is your first time, tap Create account."
          : c === 'user_already_exists' || c === 'email_exists' ? 'There is already an account with this email. Tap Sign in instead.'
          : c === 'weak_password' ? 'Choose a longer password.'
          : c === 'email_not_confirmed' ? 'Supabase wants this email confirmed first. Turn off "Confirm email" in Supabase, or use the link it emailed you.'
          : c === 'signup_disabled' ? 'New accounts are turned off in Supabase.'
          : "Couldn't sign in (" + x.message + ').');
      });
      break;
    }
    case 'sync-now': sync.syncNow(); break;
    case 'sync-out': sync.signOut().then(() => { render(); toast('Signed out. Your progress stays on this device.'); }); break;
    case 'copy-backup': {
      const text = JSON.stringify({app: 'hebrew-cards', v: 1, saved: new Date().toISOString(), data: D});
      const done = () => toast('Backup copied. Paste it into Notes or an email to keep it.');
      try { navigator.clipboard.writeText(text).then(done, () => showBackup(text)); } catch (err) { showBackup(text); }
      break;
    }
    case 'restore': restoreSheet(); break;
    case 'restore-go': {
      const err = $('#r-err');
      try {
        const o = JSON.parse(val('r-text'));
        if (!o || o.app !== 'hebrew-cards' || !o.data || !o.data.cards) throw new Error('bad');
        D = load(o.data); save(); refreshWords(); closeSheet(); render(); toast('Restored.');
      } catch (x) { err.textContent = "That doesn't look like a backup from this app."; err.hidden = false; }
      break;
    }
    case 'import': $('#s-import').click(); break;
    case 'target': targetSheet(); break;
    case 'target-save': D.settings.target = {date: val('t-date'), pct: +val('t-pct')}; D.setAt = Date.now(); save(); closeSheet(); render(); toast('Target saved.'); break;
    case 'target-off': D.settings.target = null; D.plan = null; D.setAt = Date.now(); save(); closeSheet(); render(); toast('Target removed.'); break;
    case 'import-dir': D.filters.dir = id; save(); closeSheet(); render(); toast('Switched to ' + (DIRNAME[id] || 'both ways') + '.'); break;
    case 'reset-all':
      if (!ok) { confirmSheet('Reset everything', 'All your progress, past answers, streak and edits on this device will be wiped. Words you added are kept. This cannot be undone unless you have a backup.', 'reset-all'); break; }
      D.cards = {}; D.stats = {}; D.log = {}; D.edits = {}; D.wipedAt = Date.now(); save(); refreshWords(); closeSheet(); render(); toast('Progress reset.');
      break;
  }
});
function showBackup(text) {
  openSheet(`<div class="top"><span>Backup</span><button class="link" style="color:var(--muted)" data-act="close-sheet">Close</button></div><div class="pbody">
    <label class="field"><span>Select all of this and copy it</span><textarea rows="8" readonly>${esc(text)}</textarea></label></div>`);
}
document.addEventListener('input', e => {
  if (e.target.id === 'wq') {
    wq = e.target.value; wlimit = 80;
    const pos = e.target.selectionStart; render();
    const i = $('#wq'); if (i) { i.focus(); try { i.setSelectionRange(pos, pos); } catch (x) {} }
  }
});
document.addEventListener('change', e => {
  const t = e.target, s = D.settings;
  if (t.id === 's-import') {
    const f = t.files && t.files[0]; if (!f) return;
    f.text().then(x => importNow(readProgress(x, Date.now()))).catch(() => toast("That isn't an AlgoApp progress file for this app.")).finally(() => { t.value = ''; });
    return;
  }
  if (['wcat', 'wstat', 'wgrade', 'wsort'].includes(t.id)) {
    if (t.id === 'wcat') wcat = t.value; else if (t.id === 'wstat') wstat = t.value; else if (t.id === 'wgrade') wgrade = t.value; else wsort = t.value;
    wlimit = 80; $('#wres').innerHTML = wordsResults(); return; // only the list, so the menu keeps its focus
  }
  if (t.id === 't-date' || t.id === 't-pct') { targetSay(); return; }
  if (t.id === 's-new') s.newPerDay = +t.value;
  else if (t.id === 's-keep') s.keep = +t.value;
  else if (t.id === 's-goal') s.dailyGoal = +t.value;
  else if (t.id === 's-vow') s.vowels = t.value;
  else if (t.id === 's-tr') s.translit = t.checked;
  else if (t.id === 's-au') s.autoplay = t.checked;
  else return;
  D.setAt = Date.now(); save(); toast('Saved.');
  if (t.id === 's-keep') { render(); $('#s-keep').focus(); } // the text beside it shows the percent
});
document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (!$('#sheet').hidden) { if (e.key === 'Escape') closeSheet(); return; }
  if (!S) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  const shown = S.mode === 'cram' ? S.rev : S.rev2;
  if (e.key === 'Escape') { endSession(); return; }
  if (e.key === 'r' || e.key === 'R') { if (S.cur) play(BY_ID.get(S.cur.split(':')[0]), 1); return; }
  if (e.key === ' ' || e.key === 'Enter') { if (e.target.closest && e.target.closest('button') && e.key === 'Enter') return; e.preventDefault(); if (!S.cur) return; if (!shown) reveal(); else grade(3); return; }
  if (shown && /^[1-4]$/.test(e.key)) { const g = +e.key; if (S.mode === 'cram' && (g === 2 || g === 4)) return; grade(g); }
  if (e.key === 'z' || e.key === 'u') undo();
});
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });

/* chart tooltips: value first, then what it is; same on hover, tap and keyboard focus */
let tipEl = null;
function showTip(el) {
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.setAttribute('role', 'tooltip'); document.body.appendChild(tipEl); }
  tipEl.textContent = '';
  const b = document.createElement('b'); b.textContent = el.dataset.tipv || '';
  tipEl.append(b, ' ' + (el.dataset.tip || ''));
  tipEl.hidden = false;
  const bar = (el.querySelector('i') || el).getBoundingClientRect(), r = tipEl.getBoundingClientRect();
  const x = Math.max(8, Math.min(innerWidth - r.width - 8, bar.left + bar.width / 2 - r.width / 2));
  let y = Math.min(bar.top, el.getBoundingClientRect().bottom - 20) - r.height - 10;
  if (y < 8) y = bar.bottom + 10;
  tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
}
function hideTip() { if (tipEl) tipEl.hidden = true; }
document.addEventListener('pointerover', e => { const el = e.target.closest && e.target.closest('[data-tip]'); if (el) showTip(el); else hideTip(); });
document.addEventListener('focusin', e => { const el = e.target.closest && e.target.closest('[data-tip]'); if (el) showTip(el); else hideTip(); });
window.addEventListener('scroll', hideTip, {passive: true, capture: true});
window.addEventListener('hashchange', () => { closeSheet(); route(); });

/* ------------------------------------------------------------ boot */
(function arrivals() {
  const ids = BASE.map(w => w.id);
  if (!Array.isArray(D.seen)) { D.seen = ids; save(); return; }
  const seen = new Set(D.seen), fresh = ids.filter(id => !seen.has(id));
  if (fresh.length) { D.arrived = [...new Set(D.arrived.concat(fresh))]; D.seen = D.seen.concat(fresh); save(); }
})();
if (!store) setTimeout(() => toast("This browser won't keep your progress after you close it."), 600);
try { if (window.speechSynthesis) speechSynthesis.getVoices(); } catch (e) {}
try { if (window.top !== window) loadPack(); } catch (e) { loadPack(); }
try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
try {
  if ('serviceWorker' in navigator && window.top === window && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
} catch (e) {}
try {
  if (window.HebrewSync && store) {
    sync = HebrewSync.create({
      get: () => D,
      // Progress merged with the online copy: keep it here too. Mid-session the screen is left alone.
      apply: m => { D = load(Object.assign({}, D, m)); saveHere(); refreshWords(); if (!S) render(); },
      changed: () => { if (VIEW === 'options') syncChanged(); }
    });
    sync.syncNow();
  }
} catch (e) {}
route();
}
