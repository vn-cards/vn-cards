// io.js: backup files, and the checks every stored record passes. A backup holds every store in js/db.js; restoring
// checks every record first. Anything read from a file is untrusted: each record is rebuilt field by field from
// what's allowed, never copied.

import { APP, VERSION } from './config.js';

export const BACKUP_KIND = APP + '-backup';
export const BACKUP_FORMAT = 1; // raise when the file's layout changes; a file with a newer number is refused, not guessed at
const MAX_RECORDS = 200000;
export const MAX_TEXT = 2000;
export const MAX_WORD = 200; // the Vietnamese side of a card
export const MAX_MEANING = 500;
export const MAX_EXAMPLE = 300; // an example sentence, and its English
const MAX_MS = 8.64e15; // the largest date JavaScript can hold
const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const KINDS = ['spell', 'mean']; // spell: see the meaning, type the Vietnamese · mean: see the Vietnamese, recall the meaning
const STATE_ID = /^([A-Za-z0-9_-]{1,64}):(spell|mean)$/;

// newFrom: the list (a tag) new words come from; '' = all lists. flashFront: the side Flashcards show first.
export const SETTING_DEFAULTS = {
  newPerDay: 10, spell: true, mean: true, pickFirst: true, sayPrompt: true, sayAnswer: true, theme: 'system', newFrom: '',
  flashFront: 'vi', flashShuffle: false, voice: '',
};
const SETTING_RANGE = { newPerDay: [0, 100] };
const SETTING_CHOICES = { theme: ['system', 'light', 'dark'], flashFront: ['vi', 'en'] };
const SETTING_TEXT = { newFrom: 40, voice: 300 }; // free text settings and their longest length (a tag is at most 40; voice = a voiceURI)

/** Keep only known settings, each with the default's type, numbers inside their range, strings from their list or within their length. */
export function sanitizeSettings(raw, defaults = SETTING_DEFAULTS) {
  const out = { ...defaults };
  if (!raw || typeof raw !== 'object') return out;
  for (const k of Object.keys(defaults)) {
    if (!Object.hasOwn(raw, k) || typeof raw[k] !== typeof defaults[k]) continue;
    if (typeof raw[k] === 'number') {
      if (!Number.isFinite(raw[k])) continue;
      const [lo, hi] = SETTING_RANGE[k] || [-Infinity, Infinity];
      out[k] = Math.min(hi, Math.max(lo, Math.round(raw[k])));
    } else if (typeof raw[k] === 'string') {
      const fits = Object.hasOwn(SETTING_CHOICES, k) ? SETTING_CHOICES[k].includes(raw[k])
        : Object.hasOwn(SETTING_TEXT, k) && raw[k].length <= SETTING_TEXT[k];
      if (fits) out[k] = raw[k];
    } else out[k] = raw[k];
  }
  if (!out.spell && !out.mean) out.spell = true; // at least one way to practise
  return out;
}

/** kv keys a backup may restore, each with its own check. Keys that describe this device (lastBackup) stay out. */
const KV_RESTORE = { settings: sanitizeSettings };

function sanitizeKv(pair) {
  if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !Object.hasOwn(KV_RESTORE, pair[0])) return null;
  return [pair[0], KV_RESTORE[pair[0]](pair[1])];
}

const isTime = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_MS;
const isNum = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
/**
 * Drop any lone half of a surrogate pair: a cut through an emoji leaves one, and a file can carry one. encodeURIComponent
 * throws on them, so a tag with one would break every link to its set.
 */
export function wellFormed(s) {
  if (!/[\uD800-\uDFFF]/.test(s)) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { out += s[i] + s[i + 1]; i++; }
    } else if (c < 0xdc00 || c > 0xdfff) out += s[i];
  }
  return out;
}

// cut, then trim again, so a cut never leaves a space at the end (and checking twice gives the same text)
const text = (v, max) => (typeof v === 'string' ? wellFormed(v.normalize('NFC').trim().slice(0, max)).trim() : '');

// in a tag: control characters become spaces; direction marks (which can reorder text on screen) go
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

// zero-width characters: invisible, so a word with one looks like a word without
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/g;

/** One line of plain text, as a word or a file name is shown: no direction marks, control or invisible characters. */
export function cleanWord(s) {
  return typeof s === 'string' ? s.normalize('NFC').replace(BIDI, '').replace(INVISIBLE, '').replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim() : '';
}

/** Text cut to max the way a saved card's fields are, so a file read again compares equal to what was saved. */
export const fitText = text;

/** Tags: short words, no duplicates, at most 20. */
export function cleanTags(v) {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;]/) : [];
  const out = [];
  for (const t of list) {
    const s = text(typeof t === 'string' ? t.replace(BIDI, '').replace(CONTROLS, ' ') : t, 40).replace(/\s+/g, ' ');
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * A card: one word or phrase. vi = the Vietnamese spelling (alternatives split by "/"), en = its meaning. From v0.10.0,
 * ex = an example sentence that uses the word and exEn = its English; each kept only when it has text, so a card
 * without a sentence looks as it always did.
 */
export function sanitizeCard(r) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !ID.test(r.id)) return null;
  const vi = text(cleanWord(r.vi), MAX_WORD);
  if (!vi || !isTime(r.added)) return null;
  const c = {
    id: r.id, vi, en: text(r.en, MAX_MEANING), note: text(r.note, MAX_TEXT), tags: cleanTags(r.tags),
    added: r.added, order: isNum(r.order, -1e9, 1e9) ? r.order : 0, source: text(r.source, 40),
  };
  const ex = text(r.ex, MAX_EXAMPLE), exEn = text(r.exEn, MAX_EXAMPLE);
  if (ex) c.ex = ex;
  if (exEn) c.exEn = exEn;
  return c;
}

/** A card's review state for one kind of practice (FSRS fields; dates as milliseconds). id = '<card id>:<kind>'. */
export function sanitizeState(r) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string') return null;
  const m = STATE_ID.exec(r.id);
  if (!m || r.card !== m[1] || r.kind !== m[2]) return null;
  if (!isTime(r.due) || !isTime(r.introduced) || !isInt(r.state, 0, 3) || !isInt(r.reps, 0, 1e6) || !isInt(r.lapses, 0, 1e6)) return null;
  if (!isNum(r.stability, 0, 1e6) || !isNum(r.difficulty, 0, 20) || !isNum(r.elapsed_days, 0, 1e6) || !isNum(r.scheduled_days, 0, 1e6)) return null;
  // the scheduler refuses (throws on the next answer) any memory outside these, except both 0 = never reviewed
  if (!((r.stability === 0 && r.difficulty === 0) || (r.stability >= 0.001 && r.difficulty >= 1 && r.difficulty <= 10))) return null;
  if (!isInt(r.learning_steps, 0, 100) || !(r.last_review === null || isTime(r.last_review))) return null;
  return {
    id: r.id, card: r.card, kind: r.kind, due: r.due, stability: r.stability, difficulty: r.difficulty,
    elapsed_days: r.elapsed_days, scheduled_days: r.scheduled_days, learning_steps: r.learning_steps,
    reps: r.reps, lapses: r.lapses, state: r.state, last_review: r.last_review, introduced: r.introduced,
  };
}

// Where an answer was given (v0.8.0; older answers have none): Today, a Learn round, Practice again (never changes the
// schedule) or Flashcards (Know = 3, Still learning = 1; never changes the schedule either).
export const VIA = ['today', 'learn', 'practice', 'flash'];
// How it was asked: picked from choices, typed, shown then self-rated (Today's Meaning cards), or sorted (Flashcards).
export const HOW = ['pick', 'type', 'self', 'sort'];
export const MAX_THINK = 10 * 60 * 1000; // a longer wait than this (ms) is a break, not thinking time: no time is kept

/**
 * One answer: which item, when, the rating (1 again · 2 hard · 3 good · 4 easy), the slips named, what was typed; and
 * from v0.8.0, where (via) and how it was asked, the side Flashcards showed first (front), and the milliseconds from
 * the question to the first response (ms; none when the app was put away in between); from v0.10.0, hint: true when
 * the example sentence was shown before answering.
 */
export function sanitizeLog(r) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !ID.test(r.id)) return null;
  if (typeof r.key !== 'string' || !STATE_ID.test(r.key) || !isTime(r.at) || !isInt(r.rating, 1, 4)) return null;
  const mistakes = Array.isArray(r.mistakes) ? r.mistakes.filter((c) => typeof c === 'string' && c.length <= 40).slice(0, 10) : [];
  const e = { id: r.id, key: r.key, at: r.at, rating: r.rating, mistakes, answer: text(r.answer, 200) };
  if (VIA.includes(r.via)) e.via = r.via;
  if (HOW.includes(r.how)) e.how = r.how;
  if (e.via === 'flash' && (r.front === 'vi' || r.front === 'en')) e.front = r.front;
  if (isInt(r.ms, 0, MAX_THINK)) e.ms = r.ms;
  if (r.hint === true) e.hint = true;
  return e;
}

/** One check per store in js/db.js STORES (a test makes sure none is missing). */
export const SANITIZE = { kv: sanitizeKv, cards: sanitizeCard, states: sanitizeState, log: sanitizeLog };

/**
 * dump: db.dump()'s { store: [records] }. Of kv, only the keys a restore accepts go in (settings): what describes this
 * device stays out, above all the cloud sync access key, which must never leave it in a file.
 */
export function makeBackup(dump, now = Date.now()) {
  const stores = { ...dump, kv: (Array.isArray(dump.kv) ? dump.kv : []).filter((p) => Array.isArray(p) && Object.hasOwn(KV_RESTORE, p[0])) };
  return JSON.stringify({ kind: BACKUP_KIND, format: BACKUP_FORMAT, appVersion: VERSION, exportedAt: new Date(now).toISOString(), stores });
}

/** Check a backup file. Returns { stores, count, skipped }, ready for db.load; throws on anything that isn't one. */
export function readBackup(text) {
  let o;
  try { o = JSON.parse(text); } catch { throw new Error(`Not a ${APP} backup (not valid JSON).`); }
  if (!o || o.kind !== BACKUP_KIND || !o.stores || typeof o.stores !== 'object') throw new Error(`Not a ${APP} backup.`);
  if (!Number.isInteger(o.format) || o.format < 1) throw new Error(`Not a ${APP} backup (no format number).`);
  if (o.format > BACKUP_FORMAT) throw new Error(`This backup was made by a newer ${APP}. Update the app, then restore it.`);
  const stores = {};
  let count = 0, skipped = 0;
  for (const [name, check] of Object.entries(SANITIZE)) {
    const list = Array.isArray(o.stores[name]) ? o.stores[name] : [];
    // past the cap, the answer log keeps its newest records (a backup lists them oldest first, by their time-based ids)
    const kept = name === 'log' ? list.slice(-MAX_RECORDS) : list.slice(0, MAX_RECORDS);
    const clean = kept.map(check).filter(Boolean);
    stores[name] = clean;
    count += clean.length;
    skipped += list.length - clean.length;
  }
  return { stores, count, skipped };
}

/** A new record id: time plus randomness, so two devices never pick the same one. */
export function newId(now = Date.now()) {
  const r = crypto.getRandomValues(new Uint8Array(6));
  return now.toString(36) + '-' + Array.from(r, (b) => b.toString(16).padStart(2, '0')).join('');
}
