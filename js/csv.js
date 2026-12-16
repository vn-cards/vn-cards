// csv.js: cards in and out as a spreadsheet file (CSV). Import reads comma-, semicolon- or tab-separated text with a
// header row (vi / en / note / tags, or Vietnamese / English / Notes / Section…); without one, the columns are taken
// in that order. Anything read is untrusted text: io.sanitizeCard checks each card before it is saved.

import { clean } from './viet.js';
import { cleanTags, MAX_WORD, MAX_MEANING, MAX_TEXT } from './io.js';

const MAX_ROWS = 20000;
const HEADERS = {
  vi: ['vi', 'vietnamese', 'tiếng việt', 'tieng viet', 'front', 'word', 'từ', 'tu'],
  en: ['en', 'english', 'meaning', 'back', 'definition', 'nghĩa', 'nghia'],
  note: ['note', 'notes', 'extra', 'example', 'ghi chú'],
  tags: ['tags', 'tag', 'section', 'deck', 'topic'],
};

/** Rows of fields. Handles quotes ("a, b"), doubled quotes (""), line breaks inside quotes, CRLF and a BOM. */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const first = s.split(/\r?\n/, 1)[0] || '';
  const count = (ch) => first.split(ch).length - 1;
  const sep = count('\t') > 0 ? '\t' : count(';') > count(',') ? ';' : ',';
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
      if (rows.length >= MAX_ROWS) return rows;
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

/** CSV text → { cards: [{ vi, en, note, tags }], skipped, header (true if a header row was found) }. */
export function cardsFromCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { cards: [], skipped: 0, header: false };
  const head = rows[0].map((f) => clean(f));
  const col = {};
  for (const [k, names] of Object.entries(HEADERS)) {
    const i = head.findIndex((f) => names.includes(f));
    if (i >= 0) col[k] = i;
  }
  const header = col.vi !== undefined;
  const at = header ? col : { vi: 0, en: 1, note: 2, tags: 3 };
  const cards = [];
  let skipped = 0;
  for (const r of rows.slice(header ? 1 : 0)) {
    const get = (k) => (at[k] !== undefined && r[at[k]] !== undefined ? unguard(r[at[k]].normalize('NFC').trim()) : '');
    const vi = get('vi').replace(/\s+/g, ' ');
    if (!vi || vi.length > MAX_WORD) { skipped++; continue; }
    cards.push({ vi, en: get('en').slice(0, MAX_MEANING), note: get('note').slice(0, MAX_TEXT), tags: cleanTags(get('tags')) });
  }
  return { cards, skipped, header };
}

/**
 * Which incoming cards are new: { add, dupes, tagged }. A card is a duplicate if its Vietnamese matches one already
 * here (or one earlier in the same file). A duplicate is not added twice, but it joins the file's lists (its tags):
 * `tagged` = cards already here whose tags grew, carrying the merged tags. Their meaning, note and practice history
 * stay as they are.
 */
export function planImport(existing, incoming) {
  // a word that is only punctuation cleans to '', so it matches on its own text instead (else "?!" would match "…")
  const key = (vi) => clean(vi) || vi;
  const byWord = new Map();
  for (const c of existing) byWord.set(key(c.vi), { card: c, tags: c.tags || [], old: true });
  const fresh = [];
  let dupes = 0;
  for (const c of incoming) {
    const k = key(c.vi);
    const hit = byWord.get(k);
    if (hit) { dupes++; hit.tags = cleanTags([...hit.tags, ...(c.tags || [])]); continue; }
    const e = { card: c, tags: c.tags || [], old: false };
    byWord.set(k, e);
    fresh.push(e);
  }
  const add = fresh.map((e) => ({ ...e.card, tags: e.tags }));
  const tagged = [...byWord.values()]
    .filter((e) => e.old && e.tags.length > (e.card.tags || []).length)
    .map((e) => ({ ...e.card, tags: e.tags }));
  return { add, dupes, tagged };
}

/**
 * Sync: make the cards match a master list file kept somewhere else (by hand, or by an assistant). The file is the
 * source of truth for every word in it, matched by its Vietnamese as in planImport:
 *   - a word not here is added;
 *   - a word here takes the file's spelling, meaning, note and lists; its id, and so its practice history, stays;
 *   - order follows the file (it decides which new words come first). Words here that the file doesn't have keep
 *     everything but their place: they move after the file's words, in their own order.
 * Nothing is ever deleted. A word repeated in the file gets every row's lists and the first row's text.
 * existing: cards here, in their order. incoming: cardsFromCsv's cards.
 * Returns { add (new cards: vi, en, note, tags, order), update (whole cards here that change), counts: { add, spelling,
 * meaning, note, lists }, lists: [{ tag, plus, minus }] (words joining or leaving each list), notInFile, order (count
 * of cards that only move) }.
 */
export function planSync(existing, incoming) {
  const key = (vi) => clean(vi) || vi;
  const file = new Map();
  for (const c of incoming) {
    const k = key(c.vi);
    const e = file.get(k);
    if (e) e.tags = cleanTags([...e.tags, ...(c.tags || [])]);
    else file.set(k, { vi: c.vi, en: c.en || '', note: c.note || '', tags: c.tags || [] });
  }
  const here = new Map();
  for (const c of existing) if (!here.has(key(c.vi))) here.set(key(c.vi), c); // a word here twice: the first one syncs

  const add = [], update = [];
  const counts = { add: 0, spelling: 0, meaning: 0, note: 0, lists: 0 };
  const lists = new Map();
  const bump = (tag, way) => { const d = lists.get(tag) || { tag, plus: 0, minus: 0 }; d[way]++; lists.set(tag, d); };
  let order = 0, moved = 0;
  const synced = new Set();
  for (const [k, f] of file) {
    const c = here.get(k);
    if (!c) {
      add.push({ ...f, order: order++ });
      counts.add++;
      f.tags.forEach((t) => bump(t, 'plus'));
      continue;
    }
    synced.add(c);
    const had = c.tags || [];
    const join = f.tags.filter((t) => !had.includes(t)), leave = had.filter((t) => !f.tags.includes(t));
    const changes = [c.vi !== f.vi && 'spelling', (c.en || '') !== f.en && 'meaning', (c.note || '') !== f.note && 'note', (join.length || leave.length) && 'lists'].filter(Boolean);
    changes.forEach((x) => counts[x]++);
    join.forEach((t) => bump(t, 'plus'));
    leave.forEach((t) => bump(t, 'minus'));
    if (changes.length || c.order !== order) {
      if (!changes.length) moved++;
      update.push({ ...c, vi: f.vi, en: f.en, note: f.note, tags: f.tags, order });
    }
    order++;
  }
  let notInFile = 0;
  for (const c of existing) {
    if (synced.has(c)) continue;
    notInFile++;
    if (c.order !== order) { update.push({ ...c, order }); moved++; }
    order++;
  }
  return { add, update, counts, lists: [...lists.values()], notInFile, order: moved };
}

// A spreadsheet runs a cell that starts with = + - or @ (or a tab or line break before one) as a formula, even inside
// quotes, and a formula can fetch from other sites or start programs (Excel's DDE). Cards can come from someone else's
// file, so the export puts an apostrophe in front of such a cell: the spreadsheet then shows it as text. Import takes
// that one apostrophe off again, so a file exported here reads back unchanged.
const FORMULA = /^'*[=+\-@\t\r\n]/;
const guard = (s) => (FORMULA.test(s) ? "'" + s : s);
const unguard = (s) => (s[0] === "'" && FORMULA.test(s.slice(1)) ? s.slice(1) : s);

const cell = (v) => {
  const s = guard(String(v ?? ''));
  return /[",;\t\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

/** Cards → CSV text with a header row (opens in a spreadsheet; imports back into vn-cards). */
export function toCsv(cards) {
  const lines = [['vi', 'en', 'note', 'tags'].join(',')];
  for (const c of cards) lines.push([c.vi, c.en, c.note, (c.tags || []).join('; ')].map(cell).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
