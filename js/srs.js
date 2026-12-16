// srs.js: when each card comes back. Wraps the FSRS scheduler (vendor/ts-fsrs.js, MIT) and builds a practice session:
// cards due now before today's new cards. Pure functions: no storage, no page; app.js saves what these return.

import { fsrs, generatorParameters, createEmptyCard } from '../vendor/ts-fsrs.js';
import { KINDS } from './io.js';

const VI_ORDER = new Intl.Collator('vi'); // one collator: far faster than localeCompare per pair on a long list

export const AGAIN = 1, HARD = 2, GOOD = 3, EASY = 4;
const MIN = 60000, HOUR = 3600000, DAY = 86400000;
export const ROLLOVER_HOUR = 3; // a new day starts at 3 am, so a late evening still counts as the same day
const MAX_DAYS = 1e6; // the most days io.sanitizeState accepts, so a state saved here always restores from a backup
const SOON = 20 * MIN; // an item due again within this stays in the session (a learning step)

// retention 0.9: aim to still know 9 in 10 cards when they come back. Fuzz spreads out cards learned together.
const scheduler = fsrs(generatorParameters({ request_retention: 0.9, maximum_interval: 3650, enable_fuzz: true }));

/** now: a last review later than now (a clock that was wrong, or a hand-made backup) would make FSRS throw: use now. */
function toCard(s, now) {
  return {
    due: new Date(s.due), stability: s.stability, difficulty: s.difficulty, elapsed_days: s.elapsed_days,
    scheduled_days: s.scheduled_days, learning_steps: s.learning_steps, reps: s.reps, lapses: s.lapses, state: s.state,
    last_review: s.last_review === null ? undefined : new Date(Math.min(s.last_review, now)),
  };
}

function toStored(c, cardId, kind, introduced) {
  return {
    id: `${cardId}:${kind}`, card: cardId, kind, due: +c.due, stability: c.stability, difficulty: c.difficulty,
    elapsed_days: Math.min(c.elapsed_days || 0, MAX_DAYS), scheduled_days: Math.min(c.scheduled_days || 0, MAX_DAYS), learning_steps: c.learning_steps || 0,
    reps: c.reps, lapses: c.lapses, state: c.state, last_review: c.last_review ? +c.last_review : null, introduced,
  };
}

/** An answer that moved the schedule: not Practice again or Flashcards, which are kept in the log only (v0.8.0). */
export const scheduled = (l) => l.via !== 'practice' && l.via !== 'flash';

/** The state of an item never practised (not saved until it is answered once). */
export function freshState(cardId, kind, now) { return toStored(createEmptyCard(new Date(now)), cardId, kind, now); }

/** Answer an item: 1 again · 2 hard · 3 good · 4 easy. Returns the new state to save. */
export function rate(stored, rating, now) {
  const { card } = scheduler.next(usable(stored, now), new Date(now), rating);
  return toStored(card, stored.card, stored.kind, stored.introduced);
}

/**
 * The scheduler throws on a memory state it can't use (the backup check keeps these out; this covers any stored
 * before it did). Such an item starts over as new instead of sticking at the front of practice.
 */
function usable(stored, now) {
  const c = toCard(stored, now);
  const ok = (c.stability === 0 && c.difficulty === 0) || (c.stability >= 0.001 && c.difficulty >= 1 && c.difficulty <= 10);
  return ok ? c : createEmptyCard(new Date(now));
}

/** How long until the item comes back for each answer: { 1: ms, 2: ms, 3: ms, 4: ms }. */
export function preview(stored, now) {
  const r = scheduler.repeat(usable(stored, now), new Date(now));
  return { 1: +r[1].card.due - now, 2: +r[2].card.due - now, 3: +r[3].card.due - now, 4: +r[4].card.due - now };
}

/** 90000 → '2 min', 3 days → '3 days'. */
export function spanWords(ms) {
  const m = Math.max(1, Math.round(ms / MIN));
  if (m < 60) return `${m} min`;
  const hours = Math.round(ms / HOUR);
  if (hours < 24) return `${hours} h`;
  const d = Math.round(ms / DAY);
  if (d < 31) return `${d} day${d === 1 ? '' : 's'}`;
  if (d < 365) return `${Math.round(d / 30.4)} mo`;
  return `${Math.round((d / 365) * 10) / 10} yr`;
}

/** When "today" started (3 am local time). */
export function dayStart(now) {
  const d = new Date(now - ROLLOVER_HOUR * HOUR);
  d.setHours(0, 0, 0, 0);
  return d.getTime() + ROLLOVER_HOUR * HOUR;
}

const byOrder = (a, b) => a.order - b.order || a.added - b.added || (a.id < b.id ? -1 : 1);

/**
 * The lists (a card's tags) for choosing where new words come from: [{ tag, words, waiting }], sorted by name.
 * waiting = words in the list with a kind of practice (of those switched on) not started yet.
 */
export function lists(cards, states, settings) {
  const kinds = KINDS.filter((k) => settings[k]);
  const have = new Set(states.map((s) => s.id));
  const byTag = new Map();
  for (const c of cards) {
    const waits = kinds.some((k) => !have.has(`${c.id}:${k}`));
    for (const t of c.tags) {
      const e = byTag.get(t) || { tag: t, words: 0, waiting: 0 };
      e.words++;
      if (waits) e.waiting++;
      byTag.set(t, e);
    }
  }
  return [...byTag.values()].sort((a, b) => VI_ORDER.compare(a.tag, b.tag));
}

/**
 * The practice session for now: { items: [{ key, card, kind, state (null = new) }], due, fresh, newCards, doneToday,
 * newFrom, waiting }. Writing items (due ones oldest first, then new), then meaning items the same way. New cards are
 * limited to settings.newPerDay a day, counting cards first practised today, and come from settings.newFrom (one
 * list) when it is set; due cards come back whatever their list. waiting = words not started yet that new words can
 * still come from.
 */
export function buildSession({ cards, states, log = [], settings, now }) {
  const kinds = KINDS.filter((k) => settings[k]);
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const stateById = new Map(states.map((s) => [s.id, s]));
  const start = dayStart(now), end = start + DAY; // dates past today (a wrong clock, a hand-made backup) never count as today
  const due = states.filter((s) => kinds.includes(s.kind) && cardById.has(s.card) && s.due <= now).sort((a, b) => a.due - b.due);
  const introducedToday = new Set(states.filter((s) => s.introduced >= start && s.introduced < end).map((s) => s.card));
  const slots = Math.max(0, settings.newPerDay - introducedToday.size);
  const started = new Set(states.map((s) => s.card));
  // new words from one list when one is chosen; a list no card has any more means all lists again
  const from = settings.newFrom && cards.some((c) => c.tags.includes(settings.newFrom)) ? settings.newFrom : '';
  const inList = (c) => !from || c.tags.includes(from);
  // cards never practised, then cards with a kind not yet started (a kind switched on later)
  const pending = cards.filter((c) => kinds.some((k) => !stateById.has(`${c.id}:${k}`))).sort((a, b) => (started.has(a.id) - started.has(b.id)) || byOrder(a, b));
  const newCards = [];
  for (const c of pending) {
    if (introducedToday.has(c.id)) newCards.push(c); // already counted today, whichever list it is in
    else if (inList(c) && newCards.filter((n) => !introducedToday.has(n.id)).length < slots) newCards.push(c);
  }
  const waiting = pending.filter((c) => !introducedToday.has(c.id) && inList(c)).length;
  const fresh = (kind) => newCards.filter((c) => kinds.includes(kind) && !stateById.has(`${c.id}:${kind}`))
    .map((c) => ({ key: `${c.id}:${kind}`, card: c, kind, state: null }));
  const dueOf = (kind) => due.filter((s) => s.kind === kind).map((s) => ({ key: s.id, card: cardById.get(s.card), kind, state: s }));
  // all writing first, then all meaning, so a phone's keyboard stays up through the typing part
  const items = [...dueOf('spell'), ...fresh('spell'), ...dueOf('mean'), ...fresh('mean')];
  const done = log.filter((l) => scheduled(l) && l.at >= start && l.at < end).length;
  return { items, due: due.length, fresh: items.length - due.length, newCards: newCards.length, doneToday: done, newFrom: from, waiting };
}

/** After an answer: put the item back in the session if it is due again soon (a learning step), a few items later. */
export function requeue(items, item, newState, now) {
  if (newState.due - now > SOON) return items;
  const at = Math.min(items.length, 3);
  return [...items.slice(0, at), { ...item, state: newState }, ...items.slice(at)];
}

/** The next time anything is due, or null. */
export function nextDue(states, settings) {
  const kinds = KINDS.filter((k) => settings[k]);
  let next = null;
  for (const s of states) if (kinds.includes(s.kind) && (next === null || s.due < next)) next = s.due;
  return next;
}

/** The slips named in the last `days` days, most frequent first: [{ code, n }]. */
export function slips(log, now, days = 7) {
  const since = now - days * DAY;
  const counts = new Map();
  for (const l of log) if (l.at >= since && l.at <= now) for (const c of l.mistakes) counts.set(c, (counts.get(c) || 0) + 1);
  return [...counts].map(([code, n]) => ({ code, n })).sort((a, b) => b.n - a.n || (a.code < b.code ? -1 : 1));
}
