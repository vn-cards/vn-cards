// viet.js: reading Vietnamese spelling. Splits a typed answer into syllables, separates each syllable's tone mark from
// its letters, and names what differs from the expected word in the terms a speaker uses: the tone mark (hỏi or ngã?),
// a vowel mark (ơ or o?), the first consonant (gi or d?), the ending (ng or n?).
// Old and new tone placement (hoà / hòa, thuỷ / thủy) count as the same spelling, and so do i / y (kỹ / kĩ, quý / quí).

// tone marks as combining characters (after NFD)
const TONE_MARKS = { '\u0300': 'huyền', '\u0301': 'sắc', '\u0309': 'hỏi', '\u0303': 'ngã', '\u0323': 'nặng' };
export const TONES = ['ngang', 'huyền', 'sắc', 'hỏi', 'ngã', 'nặng'];
/** Each tone shown on the letter a: ngang a, huyền à, sắc á, hỏi ả, ngã ã, nặng ạ. */
export const TONE_ON_A = { ngang: 'a', huyền: 'à', sắc: 'á', hỏi: 'ả', ngã: 'ã', nặng: 'ạ' };

const INITIALS = ['ngh', 'ng', 'nh', 'ch', 'tr', 'th', 'ph', 'kh', 'gh', 'gi', 'qu', 'b', 'c', 'd', 'đ', 'g', 'h', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'x'];
const FINALS = ['ng', 'nh', 'ch', 'c', 'm', 'n', 'p', 't'];
const PUNCT = /[.,!?;:"“”'‘’()[\]{}…–—]/g;
const COMBINING = /[\u0300-\u036f]/g;

/** Lower case, NFC, no punctuation, single spaces. */
export function clean(s) {
  return String(s ?? '').normalize('NFC').toLowerCase().replace(PUNCT, ' ').replace(/\s+/g, ' ').trim();
}

/** Syllables of a phrase (spaces and hyphens both separate syllables). */
export function syllables(s) {
  const c = clean(String(s ?? '').replace(/-/g, ' '));
  return c ? c.split(' ') : [];
}

/** Plain letters, for searching and for "typed without marks": "Thể dục" → "the duc". */
export function plain(s) {
  return clean(s).normalize('NFD').replace(COMBINING, '').replace(/đ/g, 'd');
}

/**
 * One syllable → { text, base (letters with vowel marks, no tone), tone, skeleton (plain a–z), initial, vowel, final, ok }.
 * ok is false for anything that isn't letters with at most one tone mark.
 */
export function analyze(syl) {
  const nfd = String(syl).normalize('NFD');
  let tone = 'ngang', tones = 0, rest = '';
  for (const ch of nfd) {
    if (TONE_MARKS[ch]) { tone = TONE_MARKS[ch]; tones++; } else rest += ch;
  }
  const base = rest.normalize('NFC');
  const skeleton = rest.replace(COMBINING, '').replace(/đ/g, 'd');
  let initial = INITIALS.find((i) => base.startsWith(i) && base.length > i.length) || '';
  if (initial === 'gi' && !/[aăâeêoôơuưy]/.test(base.slice(2))) initial = 'g'; // gì, gìn: the i is the vowel
  let middle = base.slice(initial.length);
  const final = FINALS.find((f) => middle.endsWith(f) && middle.length > f.length) || '';
  middle = middle.slice(0, middle.length - final.length);
  return { text: syl, base, tone, skeleton, initial, vowel: middle, final, ok: tones <= 1 && /^[a-zđăâêôơư]+$/.test(base) };
}

/** Same letters, allowing i / y after a consonant (kĩ / kỹ, quí / quý, lí / lý). */
function sameBase(x, y) {
  if (x.base === y.base) return true;
  return x.initial !== '' && x.initial === y.initial && x.final === '' && y.final === ''
    && /^[iy]$/.test(x.vowel) && /^[iy]$/.test(y.vowel);
}

const sameSyllable = (a, b) => { const x = analyze(a), y = analyze(b); return x.tone === y.tone && sameBase(x, y); };
const hasMarks = (s) => /[^\u0000-\u007f]/.test(String(s).normalize('NFC'));
const pair = (a, b) => [a || '–', b || '–'].sort().join('/');
// gì, gìn: parsed as g + i (the i is the vowel), but a speaker thinks of them as starting with gi
const ini = (x) => (x.initial === 'g' && x.vowel.startsWith('i') ? 'gi' : x.initial);
const vow = (x) => (ini(x) === 'gi' && x.initial === 'g' ? x.vowel.slice(1) || 'i' : x.vowel);

/** The expected answer may hold alternatives: "bố / ba", "xin lỗi; lỗi". Text in brackets is a note, not an answer. */
export function variants(expected) {
  return String(expected ?? '').replace(/\(.*?\)|\[.*?\]/g, ' ').split(/[/;|]/).map(clean).filter(Boolean);
}

/** True when two spellings are the same word (case, punctuation, tone placement and i / y ignored). */
export function sameSpelling(a, b) {
  const x = syllables(a), y = syllables(b);
  return x.length > 0 && x.length === y.length && x.every((s, i) => sameSyllable(s, y[i]));
}

/**
 * Compare a typed answer with the expected spelling.
 * Returns { ok, target (the variant compared against), perSyllable: [{ expected, typed, ok }], mistakes: [{ code, text }], also }.
 * code is for counting slips over time, one pair per kind: 'tone:hỏi/ngã', 'tone:missing', 'tone:extra', 'mark:o/ơ',
 * 'initial:d/gi', 'final:n/ng', 'vowel:i/iê', 'syllables', 'nomarks'. also: the spelling as written on the card, when
 * the typed one is an accepted variant of it (kĩ for kỹ).
 */
export function check(expected, typed) {
  const vs = variants(expected);
  const t = syllables(typed);
  if (!vs.length || !t.length) return { ok: false, target: vs[0] || '', perSyllable: [], mistakes: [], also: '' };
  for (const v of vs) {
    if (sameSpelling(v, typed)) {
      const exact = syllables(v).every((s, i) => analyze(s).base === analyze(t[i]).base);
      return { ok: true, target: v, perSyllable: syllables(v).map((s, i) => ({ expected: s, typed: t[i], ok: true })), mistakes: [], also: exact ? '' : v };
    }
  }
  // compare with the closest variant: same syllable count first, then the most syllables with the right letters
  const score = (v) => { const e = syllables(v); return (e.length === t.length ? 1000 : 0) + e.filter((s, i) => t[i] && analyze(t[i]).skeleton === analyze(s).skeleton).length; };
  const target = vs.slice().sort((a, b) => score(b) - score(a))[0];
  const e = syllables(target);
  const mistakes = [];
  const add = (code, text) => { if (!mistakes.some((m) => m.text === text)) mistakes.push({ code, text }); };

  if (e.length !== t.length) {
    add('syllables', `${e.length} syllable${e.length === 1 ? '' : 's'} expected, ${t.length} typed`);
    return { ok: false, target, perSyllable: e.map((s, i) => ({ expected: s, typed: t[i] || '', ok: !!t[i] && sameSyllable(s, t[i]) })), mistakes, also: '' };
  }
  const perSyllable = e.map((s, i) => ({ expected: s, typed: t[i], ok: sameSyllable(s, t[i]) }));
  if (!hasMarks(typed) && hasMarks(target) && e.every((s, i) => analyze(s).skeleton === analyze(t[i]).skeleton)) {
    add('nomarks', 'Right letters, no marks: add the tone and vowel marks');
    return { ok: false, target, perSyllable, mistakes, also: '' };
  }
  e.forEach((s, i) => {
    if (perSyllable[i].ok) return;
    const x = analyze(s), y = analyze(t[i]);
    if (x.tone !== y.tone) {
      if (y.tone === 'ngang') add('tone:missing', `${s}: tone mark left off (${x.tone}, ${TONE_ON_A[x.tone]})`);
      else if (x.tone === 'ngang') add('tone:extra', `${s}: no tone mark (you wrote ${y.tone}, ${TONE_ON_A[y.tone]})`);
      else add('tone:' + pair(x.tone, y.tone), `${s}: ${x.tone} (${TONE_ON_A[x.tone]}), not ${y.tone} (${TONE_ON_A[y.tone]})`);
    }
    if (sameBase(x, y)) return;
    if (x.skeleton === y.skeleton) { // the same letters, with a vowel mark or đ different
      const xs = [...x.base], ys = [...y.base];
      xs.forEach((c, k) => { if (c !== ys[k]) add('mark:' + pair(c, ys[k]), `${s}: ${c}, not ${ys[k]}`); });
      return;
    }
    let named = false;
    const [xi, yi, xv, yv] = [ini(x), ini(y), vow(x), vow(y)];
    if (xi !== yi) { named = true; add('initial:' + pair(xi, yi), `${s}: starts with ${xi || 'a vowel'}, not ${yi || 'a vowel'}`); }
    if (x.final !== y.final) { named = true; add('final:' + pair(x.final, y.final), `${s}: ends in ${x.final || 'the vowel'}, not ${y.final || 'the vowel'}`); }
    if (xv !== yv) { named = true; add('vowel:' + pair(xv, yv), `${s}: vowel ${xv || '–'}, not ${yv || '–'}`); }
    if (!named) add('spelling', `${s}, not ${t[i]}`);
  });
  return { ok: false, target, perSyllable, mistakes, also: '' };
}

/** Words for a mistake code, for the slips summary: 'tone:hỏi/ngã' → 'hỏi ↔ ngã (tone)'. */
export function codeLabel(code) {
  const fixed = {
    'tone:missing': 'tone mark left off', 'tone:extra': 'tone mark where none goes', syllables: 'syllables missing or extra',
    nomarks: 'typed without marks', spelling: 'other spelling',
  };
  if (Object.hasOwn(fixed, code)) return fixed[code];
  const [kind, p] = String(code).split(':');
  const what = { tone: 'tone', mark: 'mark', initial: 'first letters', final: 'ending', vowel: 'vowel' }[kind] || kind;
  return p ? `${p.split('/').join(' ↔ ')} (${what})` : what;
}
