// study.js: sets, and the Quizlet-style ways to study one. A set is a list (a card's tag), or All words.
// Flashcards: flip each card, sort it into Know or Still learning, go round the Still learning pile again. It never
// touches the schedule. Learn: rounds of a few words that go from picking the answer to typing it. Its answers are
// scheduled like any other, so a word mastered here comes back in Today when it's due. Practice again: Learn's rounds
// over words already started, weakest first, without touching the schedule.
// Pure functions: no storage, no page; app.js draws and saves.

import { KINDS } from './io.js';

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
