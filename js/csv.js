// csv.js: cards in and out as a spreadsheet file (CSV). Import reads comma-, semicolon- or tab-separated text with a
// header row (vi / en / note / tags, or Vietnamese / English / Notes / Section…, and from v0.10.0 example /
// example_en: a sentence that uses the word, and its English); without one, the first four columns are taken in that
// order. Anything read is untrusted text: io.sanitizeCard checks each card before it is saved.

import { clean } from './viet.js';
import { cleanTags, cleanWord, fitText, MAX_WORD, MAX_MEANING, MAX_TEXT, MAX_EXAMPLE } from './io.js';

const MAX_ROWS = 20000;
const HEADERS = {
  vi: ['vi', 'vietnamese', 'tiếng việt', 'tieng viet', 'front', 'word', 'từ', 'tu'],
  en: ['en', 'english', 'meaning', 'back', 'definition', 'nghĩa', 'nghia'],
  note: ['note', 'notes', 'extra', 'ghi chú'],
  tags: ['tags', 'tag', 'section', 'deck', 'topic'],
  ex: ['example', 'sentence', 'example sentence', 'ví dụ', 'vi du', 'câu ví dụ'],
  exEn: ['example_en', 'example en', 'example english', 'sentence_en', 'sentence en', 'translation'],
  // a mark here asks Sync to delete the word, and Import never adds it
  del: ['delete', 'remove', 'xoá', 'xóa'],
};
// only these marks delete; any other text in the column is reported as unreadable and the word is kept
const MARKS = ['x', '✓', '✔', '✗', '✘', 'yes', 'y', '1', 'true', 'delete', 'remove', 'xoá', 'xóa', 'có'];
const NOT_MARKED = ['', 'no', 'n', '0', 'false', 'không', 'khong'];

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
      if (rows.length >= MAX_ROWS) { rows.cut = /\S/.test(s.slice(i + 1)); return rows; } // cut: rows were left unread
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

/**
 * CSV text → { cards: [{ vi, en, note, tags, ex, exEn, del? }], skipped, header (true if a header row was found), cols
 * (the columns the file has: vi, en, note, tags, ex, exEn, del), odd (delete-column texts that are neither a mark nor blank / no),
 * cut (true if rows past MAX_ROWS were left unread) }. del: true marks a row whose delete column holds a MARKS mark
 * (only read when the header names that column). Text is cut the way io.sanitizeCard cuts it.
 */
export function cardsFromCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { cards: [], skipped: 0, header: false, cols: [], odd: [], cut: false };
  const head = rows[0].map((f) => clean(f));
  const col = {};
  for (const [k, names] of Object.entries(HEADERS)) {
    const i = head.findIndex((f) => names.includes(f));
    if (i >= 0) col[k] = i;
  }
  const header = col.vi !== undefined;
  const at = header ? col : { vi: 0, en: 1, note: 2, tags: 3 };
  const cards = [], odd = [];
  let skipped = 0;
  for (const r of rows.slice(header ? 1 : 0)) {
    const get = (k) => (at[k] !== undefined && r[at[k]] !== undefined ? unguard(r[at[k]].normalize('NFC').trim()) : '');
    const vi = cleanWord(get('vi'));
    if (!vi || vi.length > MAX_WORD) { skipped++; continue; }
    const card = {
      vi, en: fitText(get('en'), MAX_MEANING), note: fitText(get('note'), MAX_TEXT), tags: cleanTags(get('tags')),
      ex: fitText(get('ex'), MAX_EXAMPLE), exEn: fitText(get('exEn'), MAX_EXAMPLE),
    };
    if (header) {
      const mark = cleanWord(get('del')).toLowerCase();
      if (MARKS.includes(mark)) card.del = true;
      else if (!NOT_MARKED.includes(mark)) odd.push(mark);
    }
    cards.push(card);
  }
  return { cards, skipped, header, cols: Object.keys(at), odd, cut: !!rows.cut };
}

/**
 * Which incoming cards are new: { add, dupes, tagged }. A card is a duplicate if its Vietnamese matches one already
 * here (or one earlier in the same file). A duplicate is not added twice, but it joins the file's lists (its tags):
 * `tagged` = cards already here whose tags grew, carrying the merged tags. Their meaning, note and practice history
 * stay as they are. A word the file marks for deletion (del, on any of its rows) is left out: Import only adds.
 */
export function planImport(existing, incoming) {
  // a word that is only punctuation cleans to '', so it matches on its own text instead (else "?!" would match "…")
  const key = (vi) => clean(vi) || vi;
  const byWord = new Map();
  for (const c of existing) byWord.set(key(c.vi), { card: c, tags: c.tags || [], old: true });
  const fresh = [];
  let dupes = 0;
  const marked = new Set(incoming.filter((c) => c.del).map((c) => key(c.vi)));
  for (const c of incoming) {
    const k = key(c.vi);
    if (marked.has(k)) continue;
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
 *   - a word here takes the file's spelling, meaning, note, example sentence (ex, exEn: one change) and lists; its
 *     id, and so its practice history, stays. A column the file doesn't have (cols) changes nothing: its field keeps
 *     the value here. A blank cell in a column it has clears the field (counted apart, as clearMeaning / clearNote /
 *     clearExample);
 *   - order follows the file (it decides which new words come first). Words here that the file doesn't have keep
 *     everything but their place: they move after the file's words, in their own order;
 *   - a word whose row is marked for deletion (del) is deleted here, every copy of it; the mark wins over an unmarked
 *     row for the same word, and a marked word that isn't here is ignored (never added).
 * Nothing else is ever deleted: a word the file leaves out stays. A word repeated in the file gets every row's lists
 * and the first row's text.
 * base (cloud sync): the cards of the file as it was last applied here, or null. With it, only what the file changed
 * since then is applied: a field whose cell is the same as in base keeps the value here (an edit made here stays), and
 * a word deleted here whose row hasn't changed isn't added again.
 * existing: cards here, in their order. incoming, cols: cardsFromCsv's cards and cols.
 * Returns { add (new cards: vi, en, note, tags, ex, exEn, order), update (whole cards here that change), remove (whole
 * cards here to delete), counts: { add, spelling, meaning, note, clearMeaning, clearNote, lists, leave, remove, example,
 * clearExample }, lists:
 * [{ tag, plus, minus }] (words joining or leaving each list; leave counts the leavings of words that stay),
 * notInFile, order (count of cards that only move), unmatched (marked words that aren't here, as the file spells them),
 * kept (words deleted here that the file still has, unchanged) }.
 */
export function planSync(existing, incoming, cols = ['vi', 'en', 'note', 'tags'], base = null) {
  const key = (vi) => clean(vi) || vi;
  const has = new Set(cols);
  const { file, marked } = fileRows(incoming, key);
  const was = base ? fileRows(base, key).file : null;
  const same = (a, b) => (Array.isArray(a) ? JSON.stringify(a) === JSON.stringify(b) : a === b);
  const here = new Map();
  for (const c of existing) if (!here.has(key(c.vi))) here.set(key(c.vi), c); // a word here twice: the first one syncs
  const unmatched = [...marked].filter(([k]) => !here.has(k)).map(([, vi]) => vi);

  const add = [], update = [];
  const counts = { add: 0, spelling: 0, meaning: 0, note: 0, clearMeaning: 0, clearNote: 0, lists: 0, leave: 0, remove: 0, example: 0, clearExample: 0 };
  const lists = new Map();
  const bump = (tag, way) => { const d = lists.get(tag) || { tag, plus: 0, minus: 0 }; d[way]++; lists.set(tag, d); };
  const remove = existing.filter((c) => marked.has(key(c.vi)));
  counts.remove = remove.length;
  remove.forEach((c) => (c.tags || []).forEach((t) => bump(t, 'minus')));
  const gone = new Set(remove);
  let order = 0, moved = 0, kept = 0;
  const synced = new Set();
  for (const [k, f] of file) {
    const c = here.get(k), prev = was ? was.get(k) : null;
    if (!c) {
      if (prev && FIELDS.every((x) => same(prev[x], f[x]))) { kept++; continue; } // deleted here
      add.push({ ...f, order: order++ });
      counts.add++;
      f.tags.forEach((t) => bump(t, 'plus'));
      continue;
    }
    synced.add(c);
    const had = c.tags || [];
    // a column the file doesn't have leaves the field as it is here; so does a cell the file hasn't changed (base)
    const take = (x, mine) => (!has.has(x) || (prev && same(prev[x], f[x])) ? mine : f[x]);
    const vi = prev && prev.vi === f.vi ? c.vi : f.vi;
    const en = take('en', c.en || ''), note = take('note', c.note || ''), tags = take('tags', had);
    const ex = take('ex', c.ex || ''), exEn = take('exEn', c.exEn || '');
    const join = tags.filter((t) => !had.includes(t)), leave = had.filter((t) => !tags.includes(t));
    counts.leave += leave.length;
    const changes = [
      c.vi !== vi && 'spelling',
      (c.en || '') !== en && (en ? 'meaning' : 'clearMeaning'),
      (c.note || '') !== note && (note ? 'note' : 'clearNote'),
      ((c.ex || '') !== ex || (c.exEn || '') !== exEn) && (ex || exEn ? 'example' : 'clearExample'),
      (join.length || leave.length) && 'lists',
    ].filter(Boolean);
    changes.forEach((x) => counts[x]++);
    join.forEach((t) => bump(t, 'plus'));
    leave.forEach((t) => bump(t, 'minus'));
    if (changes.length || c.order !== order) {
      if (!changes.length) moved++;
      update.push({ ...c, vi, en, note, tags, ex, exEn, order });
    }
    order++;
  }
  let notInFile = 0;
  for (const c of existing) {
    if (synced.has(c) || gone.has(c)) continue;
    notInFile++;
    if (c.order !== order) { update.push({ ...c, order }); moved++; }
    order++;
  }
  return { add, update, remove, counts, lists: [...lists.values()], notInFile, order: moved, unmatched, kept };
}

/** The fields a list file sets on a card. */
const FIELDS = ['vi', 'en', 'note', 'tags', 'ex', 'exEn'];

/** A file's rows by word (key): { file: Map of { vi, en, note, tags, ex, exEn } (a repeated word's lists joined), marked }. */
function fileRows(incoming, key) {
  const file = new Map(), marked = new Map();
  for (const c of incoming) {
    const k = key(c.vi);
    if (c.del) { if (!marked.has(k)) marked.set(k, c.vi); continue; }
    const e = file.get(k);
    if (e) e.tags = cleanTags([...e.tags, ...(c.tags || [])]);
    else file.set(k, { vi: c.vi, en: c.en || '', note: c.note || '', tags: c.tags || [], ex: c.ex || '', exEn: c.exEn || '' });
  }
  for (const k of marked.keys()) file.delete(k);
  return { file, marked };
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
  const lines = [['vi', 'en', 'note', 'tags', 'example', 'example_en'].join(',')];
  for (const c of cards) lines.push([c.vi, c.en, c.note, (c.tags || []).join('; '), c.ex, c.exEn].map(cell).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
