// When a word comes back: the same formula AlgoApp uses, FSRS-6 with its standard settings
// (ts-fsrs 5.0.0 defaults). It works on its own, with no screen, so tools/test_schedule.js can check it.
//
// Every card has a memory: st, its strength (the days until the chance of remembering it falls
// to 90%), and df, its difficulty (1 easy to 10 hard). Each answer changes both. The next gap is
// how long it takes the chance to fall to the level picked in Settings.
(function (root) {
'use strict';
const W = [0.2172, 1.1771, 3.2602, 16.1507, 7.0114, 0.57, 2.0966, 0.0069, 1.5261, 0.112, 1.0178, 1.849, 0.1133, 0.3127, 2.2934, 0.2191, 3.0004, 0.7536, 0.3332, 0.1437, 0.2];
const MIN = 6e4, DAY = 864e5;
const STEPS = [1, 10], RELEARN = [10]; // minutes between answers while a card is being learned, or learned again
const IVL_MAX = 365;                   // AlgoApp has no real limit; its gaps of years were too hopeful (see README)
const DECAY = -W[20], FACTOR = Math.pow(0.9, 1 / DECAY) - 1;

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const sod = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (t, n) => { const d = new Date(sod(t)); d.setDate(d.getDate() + n); return d.getTime(); };
const daysBetween = (a, b) => Math.max(0, Math.round((sod(b) - sod(a)) / DAY));

// Chance of remembering after so many days.
const curve = (days, st) => Math.pow(1 + FACTOR * days / st, DECAY);
// Days until the chance falls to "keep" percent.
const gap = (st, keep) => clamp(Math.round(st * (Math.pow(keep / 100, 1 / DECAY) - 1) / FACTOR), 1, IVL_MAX);

const firstDf = g => W[4] - Math.exp((g - 1) * W[5]) + 1;
const nextDf = (df, g) => clamp(W[7] * firstDf(4) + (1 - W[7]) * (df - W[6] * (g - 3) * (10 - df) / 9), 1, 10);
const strength = st => clamp(st, 0.001, 36500);
// Answered while still being learned: small steps up or down.
function shortTerm(st, g) {
  const x = Math.pow(st, -W[19]) * Math.exp(W[17] * (g - 3 + W[18]));
  return strength(st * (g >= 3 ? Math.max(1, x) : x));
}
// Remembered at a review: grows most when the word was nearly forgotten, less when it's difficult.
const remembered = (st, df, r, g) => strength(st * (1 + Math.exp(W[8]) * (11 - df) * Math.pow(st, -W[9]) * (Math.exp((1 - r) * W[10]) - 1) * (g === 2 ? W[15] : 1) * (g === 4 ? W[16] : 1)));
// Forgotten at a review.
const forgotten = (st, df, r) => strength(Math.min(st / Math.exp(W[17] * W[18]), W[11] * Math.pow(df, -W[12]) * (Math.pow(st + 1, W[13]) - 1) * Math.exp((1 - r) * W[14])));

// The memory after an answer. m: {s, st, df}, or null for a new card. days: since its last answer.
function recallStep(m, g, days) {
  if (!m) return {st: Math.max(W[g - 1], 0.1), df: clamp(firstDf(g), 1, 10)};
  const df = nextDf(m.df, g);
  if (m.s !== 2) return {st: shortTerm(m.st, g), df};
  const r = curve(days, m.st);
  return {st: g === 1 ? forgotten(m.st, m.df, r) : remembered(m.st, m.df, r, g), df};
}

// The learning steps: which state the card is in next, and in how many minutes it returns
// (none once it moves on to day-long gaps). s: 0 new, 1 learning, 2 reviewing, 3 learning again.
function stepOn(s, step, g) {
  if (s === 2) return g === 1 ? {s: 3, step: 0, mins: RELEARN[0]} : {s: 2, step: 0};
  const list = s === 3 ? RELEARN : STEPS, on = s === 3 ? 3 : 1;
  if (g === 1) return {s: on, step: 0, mins: list[0]};
  if (g === 2) return {s: on, step, mins: list.length > 1 ? Math.round((list[0] + list[1]) / 2) : Math.round(list[0] * 1.5)};
  if (g === 3 && step + 1 < list.length) return {s: on, step: step + 1, mins: list[step + 1]};
  return {s: 2, step: 0};
}

// A card's memory. Cards answered since this formula came in keep it with them (st and df, with mt
// saying which answer they belong to). For any other card it's worked out here, and nothing saved
// changes until the card is next answered:
// - from its answers in the review log, one by one, starting from AlgoApp's own numbers if it came from there;
// - or, if some of its answers were never logged, from its old gap and ease.
// An older version of the app moves "last" on without touching mt, so its answers are picked up too.
function memory(c, log) {
  if (c.st > 0 && c.df > 0 && c.mt === c.last) return {s: c.s, st: c.st, df: c.df, last: c.last};
  const all = log || [], es = all.slice(all.map(e => e[1]).lastIndexOf(0) + 1);
  let m = null, step = 0;
  if (c.algo) m = {s: 2, st: clamp(c.algo[0], 0.1, IVL_MAX), df: clamp(c.algo[1], 1, 10), last: c.algo[2] * 1000};
  const lastOk = es.length ? es[es.length - 1][0] === Math.floor(c.last / 1000) : !!c.algo;
  if (lastOk && es.length >= (c.reps || 0)) {
    for (const [t, g] of es) {
      const now = t * 1000, n = stepOn(m ? m.s : 0, step, g);
      m = Object.assign(recallStep(m, g, m ? daysBetween(m.last, now) : 0), {s: n.s, last: now}); step = n.step;
    }
    return {s: c.s, st: m.st, df: m.df, last: c.last};
  }
  const df = clamp(5 + (2.5 - (c.ef || 2.5)) / 0.24, 1, 10);
  return {s: c.s, st: c.ivl > 0 ? c.ivl : Math.max(W[(c.lastG || 1) - 1], 0.1), df, last: c.last};
}

// The card after an answer. g: 1 Again, 2 Hard, 3 Good, 4 Easy. keep: the chance of remembering to
// aim for, in percent. ef is no longer used, but stays so an older version can still read the card.
function next(prev, g, now, keep, log) {
  const c = prev ? Object.assign({}, prev) : {s: 0, ef: 2.5, ivl: 0, step: 0, reps: 0, lapses: 0};
  const m = prev ? memory(prev, log) : null, was = c.s;
  const days = m ? daysBetween(m.last, now) : 0;
  const n = stepOn(c.s, c.step || 0, g), after = recallStep(m, g, days);
  c.st = +after.st.toFixed(8); c.df = +after.df.toFixed(8); c.mt = now;
  c.s = n.s; c.step = n.step;
  if (was === 2 && g === 1) c.lapses++;
  c.ivl = gap(after.st, keep);
  if (was === 2 && g > 1) {
    // Hard, Good and Easy never give the same gap at a review, and always in that order.
    const of = x => gap(recallStep(m, x, days).st, keep), good = of(3), hard = Math.min(of(2), good), good2 = Math.max(good, hard + 1);
    c.ivl = Math.min(IVL_MAX, g === 2 ? hard : g === 3 ? good2 : Math.max(of(4), good2 + 1));
  }
  c.due = n.mins ? now + n.mins * MIN : addDays(now, c.ivl);
  c.reps++; c.last = now; c.lastG = g;
  return c;
}

/* ------------------------------------------------------------ study target */
// A card counts as learned once its gap is this many days.
const LEARNED = 30;
// The same random numbers every time, so the same progress always gives the same forecast.
function dice(seed) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// Plays out studying every day from today (day 0), with each review remembered as often as its
// forgetting curve says. Everything is in day numbers, so past days are below zero.
// o: cards [{st, df, ivl, last, due}], fresh (cards not started), pace (new a day), doneToday (new
// ones already started today), days (how far to look), keep, again (how often a new one is missed).
// Gives learned[d], the share learned by the end of day d, and answers, the average number a day.
function forecast(o) {
  const total = o.cards.length + o.fresh, learned = new Array(o.days + 1).fill(0);
  let answers = 0;
  const runs = total ? Math.min(8, Math.max(1, Math.ceil(400 / total))) : 0; // few words: play it more times and average
  for (let run = 0; run < runs; run++) {
    const roll = dice(run + 1), byDay = Array.from({length: o.days + 1}, () => []);
    const put = c => { if (c.due <= o.days) byDay[Math.max(0, c.due)].push(c); };
    let fresh = o.fresh, known = 0;
    for (const x of o.cards) { const c = Object.assign({}, x); if (c.ivl >= LEARNED) known++; put(c); }
    for (let d = 0; d <= o.days; d++) {
      const say = (c, g, days) => { Object.assign(c, recallStep(c.st ? {s: days ? 2 : 1, st: c.st, df: c.df} : null, g, days)); answers++; };
      const settle = c => { const was = c.ivl >= LEARNED; c.ivl = gap(c.st, o.keep); c.last = d; c.due = d + c.ivl; known += (c.ivl >= LEARNED) - was; put(c); };
      for (const c of byDay[d]) {
        const days = Math.max(0, d - c.last);
        if (!days || roll() < curve(days, c.st)) say(c, 3, days);
        else { say(c, 1, days); say(c, 3, 0); }
        settle(c);
      }
      for (let n = Math.min(fresh, Math.max(0, o.pace - (d ? 0 : o.doneToday || 0))); n > 0; n--) {
        const c = {ivl: 0}; fresh--;
        if (roll() < o.again) { say(c, 1, 0); say(c, 3, 0); }
        else say(c, 3, 0);
        say(c, 3, 0); settle(c);
      }
      learned[d] += known / total / runs;
    }
  }
  return {learned, answers: runs ? answers / runs / (o.days + 1) : 0};
}
const PACE_MAX = 50, FAR = 365;
// The fewest new words a day that reach the share (0 to 1) by the day, with what that takes.
// If even PACE_MAX a day isn't enough: ok is false, and soonest is the first day that could work (null if none within a year).
function plan(o, day, share) {
  const at = pace => { const f = forecast(Object.assign({}, o, {pace, days: day})); return {pace, share: f.learned[day], answers: f.answers}; };
  let hi = at(PACE_MAX), lo = 0;
  if (hi.share < share) return Object.assign(hi, {ok: false, soonest: reach(o, PACE_MAX, share)});
  while (hi.pace - lo > 1) { const mid = at((lo + hi.pace) >> 1); if (mid.share >= share) hi = mid; else lo = mid.pace; }
  return Object.assign(hi, {ok: true});
}
// The first day the share is reached at a pace, or null if that's more than a year away.
function reach(o, pace, share) {
  const d = forecast(Object.assign({}, o, {pace, days: FAR})).learned.findIndex(x => x >= share);
  return d < 0 ? null : d;
}

const api = {next, memory, curve, gap, forecast, plan, reach, IVL_MAX, LEARNED, PACE_MAX};
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HebrewSchedule = api;
})(typeof window !== 'undefined' ? window : globalThis);
