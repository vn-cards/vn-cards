// study.js: sets, and the Quizlet-style ways to study one. A set is a list (a card's tag), or All words.
// Flashcards: flip each card, sort it into Know or Still learning, go round the Still learning pile again. It never
// touches the schedule. Learn: rounds of a few words that go from picking the answer to typing it. Its answers are
// scheduled like any other, so a word mastered here comes back in Today when it's due. Practice again: Learn's rounds
// over words already started, weakest first, without touching the schedule. Progress: what's coming up, each day's
// answers, words known over time (replayed from the answers), and the words most missed or slowest to answer (report).
// Pure functions: no storage, no page; app.js draws and saves.

import { KINDS } from './io.js';
import { AGAIN, dayStart, scheduled, rate, freshState } from './srs.js';

const VI_ORDER = new Intl.Collator('vi'); // one collator: far faster than localeCompare per pair on a long list

export const REVIEW = 2; // FSRS's state for an item past its learning steps (ts-fsrs State.Review); 0 new, 1 learning, 3 relearning
export const ROUND = 7; // words in a Learn round

const byOrder = (a, b) => a.order - b.order || a.added - b.added || (a.id < b.id ? -1 : 1);
const kindsOn = (settings) => KINDS.filter((k) => settings[k]);

/**
 * Where a word stands: 'new' (never practised), 'mastered' (every kind switched on is past its learning steps) or
 * 'learning' (anything between, including a kind not started yet or one that was forgotten and is being relearned).
 */
export function wordStatus(card, stateById, kinds) {
  const ss = kinds.map((k) => stateById.get(`${card.id}:${k}`));
  if (ss.every((s) => !s)) return 'new';
  return ss.every((s) => s && s.state === REVIEW) ? 'mastered' : 'learning';
}

/** Counts for a group of cards: { words, new, learning, mastered }. */
export function progress(cards, stateById, kinds) {
  const p = { words: 0, new: 0, learning: 0, mastered: 0 };
  for (const c of cards) { p.words++; p[wordStatus(c, stateById, kinds)]++; }
  return p;
}

/**
 * The sets to study: All words first (tag ''), then each list by name: [{ tag, words, new, learning, mastered }].
 * A word in two lists counts in both.
 */
export function studySets(cards, states, settings) {
  const kinds = kindsOn(settings);
  const stateById = new Map(states.map((s) => [s.id, s]));
  const all = { tag: '', words: 0, new: 0, learning: 0, mastered: 0 };
  const byTag = new Map();
  for (const c of cards) {
    const st = wordStatus(c, stateById, kinds);
    all.words++;
    all[st]++;
    for (const t of c.tags) {
      const e = byTag.get(t) || { tag: t, words: 0, new: 0, learning: 0, mastered: 0 };
      e.words++;
      e[st]++;
      byTag.set(t, e);
    }
  }
  return [all, ...[...byTag.values()].sort((a, b) => VI_ORDER.compare(a.tag, b.tag))];
}

/** The cards in a set ('' = all words), in deck order. */
export function setCards(cards, tag) {
  return cards.filter((c) => !tag || c.tags.includes(tag)).sort(byOrder);
}

/** A shuffled copy (Fisher–Yates). rand() returns a number in [0, 1). */
export function shuffled(list, rand = Math.random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- Learn ----------

/**
 * One Learn round: up to `size` words of the set not mastered yet (words under way first, then new ones in deck
 * order), each asked once per kind still in its learning steps: writing first (the keyboard stays up), then meaning.
 * Returns { items: [{ key, card, kind, state (null = new) }], words (in this round), left (not mastered in the set) }.
 * A word needs two right answers in a row each way to be mastered, so a new word takes two rounds.
 */
export function learnRound(cards, stateById, settings, size = ROUND) {
  const kinds = kindsOn(settings);
  const open = cards.map((c) => ({ c, st: wordStatus(c, stateById, kinds) })).filter((x) => x.st !== 'mastered');
  const words = [...open.filter((x) => x.st === 'learning'), ...open.filter((x) => x.st === 'new')].slice(0, size).map((x) => x.c);
  const itemsOf = (kind) => (kinds.includes(kind) ? words.flatMap((c) => {
    const s = stateById.get(`${c.id}:${kind}`) || null;
    return s && s.state === REVIEW ? [] : [{ key: `${c.id}:${kind}`, card: c, kind, state: s }];
  }) : []);
  return { items: [...itemsOf('spell'), ...itemsOf('mean')], words: words.length, left: open.length };
}

/**
 * Words started today (v0.10.0): each word counts on the day of its first answer, either kind, as Today's limit counts
 * new words (the 3 am day start). stateById: every state, keyed by id; a word started yesterday doesn't count today.
 */
export function newToday(stateById, now = Date.now()) {
  const first = new Map();
  for (const st of stateById.values()) if (!first.has(st.card) || st.introduced < first.get(st.card)) first.set(st.card, st.introduced);
  const from = dayStart(now);
  let n = 0;
  for (const at of first.values()) if (at >= from && at <= now) n++;
  return n;
}

// ---------- Practice again ----------
// Rounds over a set's words already started (mastered or not), asked like Learn, weakest first. Answers go in the log
// (as 'practice') but never change the schedule: Today still brings each word back when it's due.

/**
 * The started words of a set, weakest first: the lowest memory strength (FSRS stability, in days) over the kinds
 * switched on, so the words likeliest to slip come up first; equal ones in deck order. A kind not started yet counts
 * as no memory at all (0), so a word whose Meaning was just switched on comes before one known both ways.
 */
export function practiceOrder(cards, stateById, settings) {
  const kinds = kindsOn(settings);
  const weakest = (c) => Math.min(...kinds.map((k) => { const s = stateById.get(`${c.id}:${k}`); return s ? s.stability : 0; }));
  return cards.filter((c) => wordStatus(c, stateById, kinds) !== 'new').map((c) => ({ c, w: weakest(c) }))
    .sort((a, b) => a.w - b.w || byOrder(a.c, b.c)).map((x) => x.c);
}

/** One Practice round's questions: each word once per kind switched on, writing first (as in Learn), then meaning. */
export function practiceItems(words, stateById, settings) {
  const kinds = kindsOn(settings);
  const itemsOf = (kind) => (kinds.includes(kind)
    ? words.map((c) => ({ key: `${c.id}:${kind}`, card: c, kind, state: stateById.get(`${c.id}:${kind}`) || null })) : []);
  return [...itemsOf('spell'), ...itemsOf('mean')];
}

/** After a round: the words missed come first next round, then the rest not reached yet. */
export function practiceNext(queue, roundSize, missedIds) {
  const missed = queue.slice(0, roundSize).filter((c) => missedIds.includes(c.id));
  return [...missed, ...queue.slice(roundSize)];
}

/** A meaning as an answer to pick: without a spelling hint in brackets ("thank you [cả…]" → "thank you"). */
export function meaningText(en) {
  return String(en || '').replace(/\s*\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
}

const sameMeaning = (s) => meaningText(s).toLowerCase();

/**
 * "Pick the meaning" in Learn: the card's meaning among up to n - 1 others from `pool` (other cards). No two options
 * read the same once hints, case and spaces are set aside, so the right one is never ambiguous. Returns
 * { options, answer } (both as meaningText), or null when the card has no meaning or there is nothing to mix it with.
 */
export function meaningChoices(card, pool, rand = Math.random, n = 4) {
  const answer = meaningText(card.en);
  if (!answer) return null;
  const seen = new Set([sameMeaning(card.en)]);
  const others = [];
  for (const c of shuffled(pool, rand)) {
    if (others.length >= n - 1) break;
    const k = sameMeaning(c.en);
    if (c.id === card.id || !k || seen.has(k)) continue;
    seen.add(k);
    others.push(meaningText(c.en));
  }
  if (!others.length) return null;
  return { options: shuffled([answer, ...others], rand), answer };
}

// ---------- Flashcards ----------
// A pass goes through `order` one card at a time; each is sorted into know or still (card ids). "Keep going" makes a
// new pass of the Still learning pile only; Know keeps counting across passes. One step of undo.

export function flashStart(cards, shuffle = false, rand = Math.random) {
  return { order: shuffle ? shuffled(cards, rand) : cards.slice(), i: 0, know: [], still: [], last: null, shuffle };
}

export const flashCard = (f) => f.order[f.i] || null;
export const flashDone = (f) => f.i >= f.order.length;

/** Sort the card on show: knew = true → Know, false → Still learning. */
export function flashAnswer(f, knew) {
  const c = flashCard(f);
  if (!c) return f;
  return { ...f, i: f.i + 1, know: knew ? [...f.know, c.id] : f.know, still: knew ? f.still : [...f.still, c.id], last: { knew } };
}

/** Take back the last sort: the card shows again and leaves its pile. */
export function flashUndo(f) {
  if (!f.last || f.i === 0) return f;
  const id = f.order[f.i - 1].id;
  const drop = (pile) => pile.filter((x) => x !== id);
  return { ...f, i: f.i - 1, know: f.last.knew ? drop(f.know) : f.know, still: f.last.knew ? f.still : drop(f.still), last: null };
}

/** Another pass with the Still learning pile only. */
export function flashKeepGoing(f, rand = Math.random) {
  const still = new Set(f.still);
  const rest = f.order.filter((c) => still.has(c.id));
  return { ...f, order: f.shuffle ? shuffled(rest, rand) : rest, i: 0, still: [], last: null };
}

// ---------- Progress ----------
const DAY = 86400000;
export const AHEAD = 7; // days of reviews coming up
export const BACK = 30; // days of answers looked back over
export const TOP = 10; // words in each trouble list
export const SLOW = 3000; // a word is slow at 3 seconds or more to the first response (median of its answers)
export const SLOW_MIN = 3; // timed answers a word needs before it can be called slow
export const RECOVERED = 3; // a missed word leaves the list once it's been right on this many days since its last miss day

/** Study days from `today` (a study day's start) to t's day: a day starts at 3 am; rounding absorbs a clock change's 23 or 25 hours. */
const dayOffset = (t, today) => Math.round((dayStart(t) - today) / DAY);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * The Progress page's numbers at `now`:
 * - coming: the next AHEAD days, [{ day (its start), due, done }]. due = items due that day for the kinds switched on
 *   (an overdue one counts today); done (today only) = scheduled answers already given today.
 * - days: the last BACK days, oldest first, [{ day, right, missed, started, mastered, learning }]. Every answer counts
 *   (Today, Learn, Practice again, Flashcards); missed = Again or Still learning. started = words first practised that
 *   day. mastered and learning = words in each at the end of that day (today: now), by the kinds switched on, rebuilt
 *   by replay(); unknown = words left out of those two because their replay didn't match.
 * - streak: days in a row with an answer, up to today (or up to yesterday, until today's first answer).
 * - week: { answers, right } over the last 7 days; words: { words, new, learning, mastered } over every card.
 * - missed: up to TOP words missed in the last BACK days and not recovered since (RECOVERED), by the number of different
 *   days missed (a bad sitting counts once), then the latest miss first, [{ card, days, n, last }].
 * - slow: up to TOP words with a median time to the first response of SLOW or more over at least SLOW_MIN answers, slowest first, [{ card, ms, n }].
 * Answers dated after `now` (a wrong clock) are left out everywhere; deleted words, from the trouble lists.
 */
export function report({ cards, states, log, settings, now }) {
  const kinds = kindsOn(settings);
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const today = dayStart(now);
  const dayAt = (i) => dayStart(today + i * DAY + 12 * 3600000); // the start of the day i days away, whatever the clock changes
  const coming = Array.from({ length: AHEAD }, (_, i) => ({ day: dayAt(i), due: 0, done: 0 }));
  for (const s of states) {
    if (!kinds.includes(s.kind) || !cardById.has(s.card)) continue;
    const i = Math.max(0, dayOffset(s.due, today));
    if (i < AHEAD) coming[i].due++;
  }
  const days = Array.from({ length: BACK }, (_, i) => ({ day: dayAt(i - BACK + 1), right: 0, missed: 0, started: 0 }));
  const dayOf = (t) => { const i = dayOffset(t, today) + BACK - 1; return t <= now && i >= 0 && i < BACK ? days[i] : null; };
  const answered = new Set(); // day offsets with an answer, for the streak (it can be longer than BACK)
  const per = new Map(); // card id → { n: misses, last: last miss, bad / good: the days with a miss / a right answer, ms: answer times }
  for (const l of log) {
    if (!(l.at <= now)) continue;
    answered.add(dayOffset(l.at, today));
    const d = dayOf(l.at);
    if (!d) continue;
    const miss = l.rating === AGAIN;
    if (miss) d.missed++; else d.right++;
    if (d === days[BACK - 1] && scheduled(l)) coming[0].done++;
    const key = String(l.key), id = key.slice(0, key.lastIndexOf(':'));
    if (!cardById.has(id)) continue;
    const e = per.get(id) || { n: 0, last: 0, bad: new Set(), good: new Set(), ms: [] };
    (miss ? e.bad : e.good).add(d.day);
    if (miss) { e.n++; e.last = Math.max(e.last, l.at); }
    if (Number.isFinite(l.ms)) e.ms.push(l.ms);
    per.set(id, e);
  }
  const first = new Map(); // card id → when it was first practised
  for (const s of states) if (cardById.has(s.card) && Number.isFinite(s.introduced)) first.set(s.card, Math.min(first.get(s.card) ?? Infinity, s.introduced));
  for (const t of first.values()) { const d = dayOf(t); if (d) d.started++; }
  let streak = 0;
  for (let i = answered.has(0) ? 0 : -1; answered.has(i); i--) streak++;
  const week = days.slice(-7).reduce((w, d) => ({ answers: w.answers + d.right + d.missed, right: w.right + d.right }), { answers: 0, right: 0 });
  const entries = [...per].map(([id, e]) => ({ card: cardById.get(id), ...e }));
  const recovered = (e) => { const lastDay = Math.max(...e.bad); return [...e.good].filter((day) => day > lastDay).length >= RECOVERED; };
  const missed = entries.filter((e) => e.n && !recovered(e))
    .sort((a, b) => b.bad.size - a.bad.size || b.last - a.last || byOrder(a.card, b.card))
    .slice(0, TOP).map((e) => ({ card: e.card, days: e.bad.size, n: e.n, last: e.last }));
  const slow = entries.filter((e) => e.ms.length >= SLOW_MIN).map((e) => ({ card: e.card, ms: median(e.ms), n: e.ms.length }))
    .filter((e) => e.ms >= SLOW).sort((a, b) => b.ms - a.ms || byOrder(a.card, b.card)).slice(0, TOP);
  const stateById = new Map(states.map((s) => [s.id, s]));
  const { steps, bad } = replay(states, log);
  const ends = days.map((d, i) => (i < BACK - 1 ? days[i + 1].day : now + 1));
  const unknown = knownByDay(cards, steps, bad, kinds, ends, days);
  return { coming, days, streak, week, words: progress(cards, stateById, kinds), missed, slow, unknown };
}

/**
 * Each item's schedule rebuilt from the answer log: its scheduled answers (not Practice again or Flashcards) replayed in
 * order through the scheduler from a new state, exactly as the app gave them. steps: Map item → [{ at, review }]
 * (after each answer: past its learning steps or not), for items whose replay ends at their saved state (state, reps
 * and lapses). bad: the items whose replay doesn't (a saved state with no answers behind it, an old or hand-made
 * backup): their past isn't known.
 */
export function replay(states, log) {
  const byKey = new Map();
  for (const l of log) {
    if (!scheduled(l)) continue;
    const list = byKey.get(l.key);
    if (list) list.push(l); else byKey.set(l.key, [l]);
  }
  const steps = new Map(), bad = new Set();
  for (const s of states) {
    const ls = (byKey.get(s.id) || []).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    let r = ls.length ? freshState(s.card, s.kind, ls[0].at) : null;
    const line = [];
    try {
      for (const l of ls) { r = rate(r, l.rating, l.at); line.push({ at: l.at, review: r.state === REVIEW }); }
    } catch { r = null; }
    if (r && r.state === s.state && r.reps === s.reps && r.lapses === s.lapses) steps.set(s.id, line);
    else bad.add(s.id);
  }
  return { steps, bad };
}

/**
 * Fills days[i].mastered and .learning: the words in each at ends[i], by the kinds switched on (a word is mastered when
 * every kind is past its learning steps, as in wordStatus). Returns how many words were left out (a bad item).
 */
function knownByDay(cards, steps, bad, kinds, ends, days) {
  for (const d of days) { d.mastered = 0; d.learning = 0; }
  let unknown = 0;
  for (const c of cards) {
    const keys = kinds.map((k) => `${c.id}:${k}`);
    if (keys.some((k) => bad.has(k))) { unknown++; continue; }
    const lines = keys.map((k) => steps.get(k) || []);
    if (lines.every((l) => !l.length)) continue;
    const at = lines.map(() => -1); // each line's last answer before the day's end
    ends.forEach((end, i) => {
      let started = false, all = true;
      lines.forEach((l, j) => {
        while (at[j] + 1 < l.length && l[at[j] + 1].at < end) at[j]++;
        if (at[j] < 0) all = false;
        else { started = true; if (!l[at[j]].review) all = false; }
      });
      if (started) days[i][all ? 'mastered' : 'learning']++;
    });
  }
  return unknown;
}

/** The words to practise from a report: the most missed, then the slow ones not already in. */
export function troubleWords(rep) {
  const seen = new Set();
  return [...rep.missed, ...rep.slow].map((e) => e.card).filter((c) => !seen.has(c.id) && seen.add(c.id));
}
