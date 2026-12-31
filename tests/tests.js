// tests.js: the in-browser tests. Open tests/ on the local server, and on the live site after every release.
// Results also go to window.__results, for scripted checks. Every module in js/ except app.js must be imported here
// (tools/check_release.py checks), so a new module can't go untested. All data here is made up.

import { APP, VERSION } from '../js/config.js';
import { h } from '../js/ui.js';
import { makeDb, STORES } from '../js/db.js';
import { makeBackup, readBackup, SANITIZE, BACKUP_KIND, BACKUP_FORMAT, sanitizeSettings, sanitizeCard, sanitizeState, sanitizeLog, cleanTags, wellFormed, VIA, HOW, MAX_THINK } from '../js/io.js';
import { check, analyze, syllables, plain, variants, sameSpelling, codeLabel, retone, letterSwaps, spellingChoices, findWord } from '../js/viet.js';
import { AGAIN, HARD, GOOD, EASY, freshState, rate, preview, spanWords, dayStart, buildSession, requeue, slips, nextDue, lists, scheduled } from '../js/srs.js';
import { parseCsv, cardsFromCsv, planImport, planSync, toCsv } from '../js/csv.js';
import { API, MASTER, PROGRESS, MAX_MASTER, repoName, keyOf, toBase64, fromBase64, readMaster, readProgress, writeProgress, progressSummary, needsReview, trouble, digest, markOf } from '../js/cloud.js';
import { SAMPLE } from '../js/sample.js';
import { pickVoice, viVoices, voiceQuality } from '../js/speak.js';
import { swipeVerdict, watchSwipe, SWIPE_MIN, TAP_MAX } from '../js/swipe.js';
import {
  REVIEW, ROUND, wordStatus, progress, studySets, setCards, shuffled, learnRound, meaningText, meaningChoices,
  flashStart, flashCard, flashDone, flashAnswer, flashUndo, flashKeepGoing, practiceOrder, practiceItems, practiceNext,
  report, troubleWords, replay, AHEAD, BACK, TOP, SLOW, SLOW_MIN, RECOVERED, newToday,
} from '../js/study.js';

const out = document.getElementById('out');
const results = { pass: 0, fail: 0, failures: [], done: false };
window.__results = results;
const log = (s) => { out.textContent += s + '\n'; };

function test(name, fn) {
  return Promise.resolve().then(fn).then(() => { results.pass++; log('PASS ' + name); })
    .catch((e) => { results.fail++; results.failures.push(name + ': ' + ((e && e.message) || e)); log('FAIL ' + name + ' :: ' + ((e && e.message) || e)); });
}
function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
function throws(fn, msg) { let threw = false; try { fn(); } catch { threw = true; } ok(threw, msg || 'expected an error'); }
const MIN = 60000, DAY = 86400000;
const T0 = new Date(2026, 0, 10, 9, 0).getTime(); // a made-up morning

/** The codes check() names, for compact asserts. */
const codes = (expected, typed) => check(expected, typed).mistakes.map((m) => m.code).join(' ');

async function run() {
  await test('h() keeps text as text and never writes an on* attribute', () => {
    const e = h('p', { text: '<img src=x onerror=alert(1)>', onclick: 'alert(1)', title: 'a"b', hidden: false }, '<b>x</b>', null, ['!']);
    ok(e.children.length === 0, 'no elements made from text');
    ok(e.textContent === '<img src=x onerror=alert(1)><b>x</b>!', 'text kept as typed');
    ok(!e.hasAttribute('onclick'), 'a string on* attribute is ignored');
    ok(e.getAttribute('title') === 'a"b' && !e.hasAttribute('hidden'), 'attributes');
    let clicked = 0;
    h('button', { onclick: () => clicked++ }).click();
    ok(clicked === 1, 'a function on* becomes a listener');
  });

  await test('viet: syllables are split into first letters, vowel, ending and tone', () => {
    const a = analyze('nghiêng');
    ok(a.initial === 'ngh' && a.vowel === 'iê' && a.final === 'ng' && a.tone === 'ngang' && a.ok, JSON.stringify(a));
    const b = analyze('quốc');
    ok(b.initial === 'qu' && b.vowel === 'ô' && b.final === 'c' && b.tone === 'sắc', JSON.stringify(b));
    const c = analyze('gìn');
    ok(c.initial === 'g' && c.vowel === 'i' && c.final === 'n' && c.tone === 'huyền', JSON.stringify(c));
    const d = analyze('giữ');
    ok(d.initial === 'gi' && d.vowel === 'ư' && d.tone === 'ngã', JSON.stringify(d));
    ok(analyze('đường').skeleton === 'duong' && analyze('đường').base === 'đương', 'skeleton and base');
    ok(!analyze('a1').ok && !analyze('o\u0300\u0301').ok, 'not a syllable: digits, two tone marks');
    ok(syllables(' Đà-Lạt, ok! ').join('|') === 'đà|lạt|ok', 'split on spaces and hyphens, punctuation dropped');
    ok(plain('Thể dục ĐẸP') === 'the duc dep', 'plain letters for search');
    ok(variants('bố / ba (South); cha').join('|') === 'bố|ba|cha', 'alternatives; brackets are notes');
  });

  await test('viet: the same word however it was typed', () => {
    ok(check('nghĩ', 'nghĩ').ok, 'exact');
    ok(check('Xin chào!', 'xin chào').ok, 'case and punctuation');
    ok(check('tiếng', 'tiếng'.normalize('NFD')).ok, 'decomposed input (NFD)');
    ok(check('hòa', 'hoà').ok && check('thủy', 'thuỷ').ok && check('khỏe', 'khoẻ').ok, 'old and new tone placement');
    const k = check('kỹ sư', 'kĩ sư');
    ok(k.ok && k.also === 'kỹ sư', 'i / y: right, and the card spelling shown');
    ok(check('quý', 'quí').ok && check('lý', 'lí').ok, 'i / y after a consonant');
    ok(!check('ý', 'í').ok, 'a lone y stays y');
    ok(check('bố / ba', 'ba').ok && check('cảm ơn / cám ơn', 'cám ơn').ok, 'any listed alternative');
    ok(sameSpelling('Bệnh viện', 'bệnh  viện') && !sameSpelling('bệnh viện', 'bệnh'), 'sameSpelling');
  });

  await test('viet: each slip is named the way a speaker would say it', () => {
    ok(codes('nghĩ', 'nghỉ') === 'tone:hỏi/ngã', codes('nghĩ', 'nghỉ'));
    ok(codes('sẵn sàng', 'sẳn sàng') === 'tone:hỏi/ngã', 'sẵn');
    ok(codes('bệnh viện', 'bệnh viên') === 'tone:missing', codes('bệnh viện', 'bệnh viên'));
    ok(codes('ba', 'bà') === 'tone:extra', 'extra tone');
    ok(codes('dạy', 'dậy') === 'mark:a/â', codes('dạy', 'dậy'));
    ok(codes('thư viện', 'thu viện') === 'mark:u/ư', 'u / ư');
    ok(codes('đường', 'dường') === 'mark:d/đ', 'd / đ');
    ok(codes('gì', 'dì') === 'initial:d/gi', codes('gì', 'dì'));
    ok(codes('giúp đỡ', 'dúp đỡ') === 'initial:d/gi', codes('giúp đỡ', 'dúp đỡ'));
    ok(codes('chính phủ', 'trính phủ') === 'initial:ch/tr', 'ch / tr');
    ok(codes('cuộc sống', 'cuộc xống') === 'initial:s/x', 's / x');
    ok(codes('ngân hàng', 'ngân hàn') === 'final:n/ng', codes('ngân hàng', 'ngân hàn'));
    ok(codes('xin lỗi', 'xin') === 'syllables', 'syllable count');
    ok(codes('bệnh viện', 'benh vien') === 'nomarks', 'no marks at all');
    ok(codes('nghỉ', 'nghì') === 'tone:huyền/hỏi', codes('nghỉ', 'nghì'));
    const r = check('ngân hàng', 'ngân hàn');
    ok(r.perSyllable.map((s) => s.ok).join() === 'true,false' && r.target === 'ngân hàng', 'per-syllable result');
    ok(!check('', 'a').ok && !check('a', '').ok && !check('a', '   ').ok, 'empty never counts as right');
    ok(codeLabel('tone:hỏi/ngã') === 'hỏi ↔ ngã (tone)' && codeLabel('initial:d/gi') === 'd ↔ gi (first letters)' && codeLabel('nomarks') === 'typed without marks', 'labels');
  });

  await test('viet: look-alike spellings for "pick the spelling"', () => {
    const eq = (a, b, msg) => ok(a === b, `${msg || ''} got ${a}, want ${b}`);
    eq(retone('nghĩ', 'hỏi'), 'nghỉ'); eq(retone('nghĩ', 'ngang'), 'nghi'); eq(retone('Nghĩ', 'nặng'), 'nghị', 'lower case:');
    eq(retone('mua', 'sắc'), 'múa'); eq(retone('khoai', 'sắc'), 'khoái'); eq(retone('gi', 'huyền'), 'gì');
    eq(retone('tiên', 'sắc'), 'tiến'); eq(retone('người', 'sắc'), 'ngưới'); eq(retone('toan', 'sắc'), 'toán');
    ok(check('hòa', retone('hoa', 'huyền')).ok && check('thủy', retone('thuy', 'hỏi')).ok, 'placement the checker accepts');
    ok(retone('x1', 'sắc') === null && retone('nghĩ', 'nope') === null, 'unreadable → null');
    const has = (list, w) => ok(list.includes(w), `${w} missing from ${list.join(', ')}`);
    has(letterSwaps('giữ'), 'dữ'); has(letterSwaps('dì'), 'gì'); has(letterSwaps('dì'), 'vì'); has(letterSwaps('gì'), 'dì');
    has(letterSwaps('trường'), 'chường'); has(letterSwaps('trường'), 'trườn'); has(letterSwaps('sửa'), 'xửa'); has(letterSwaps('mát'), 'mác');
    ok(letterSwaps('nghĩ').length === 0, 'nothing to swap in nghĩ');

    let seed = 42;
    const rng = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; // made-up, repeatable
    const one = (a, b) => syllables(a).filter((s, i) => s !== syllables(b)[i]).length;
    for (const word of ['nghĩ', 'sửa', 'Năm', 'bệnh viện', 'sửa chữa', 'dì', 'bố / ba', 'xin lỗi (sorry)', 'trường học']) {
      const c = spellingChoices(word, rng);
      ok(c && c.options.length === 4 && new Set(c.options).size === 4, `${word}: 4 different options`);
      ok(c.options.includes(c.answer) && check(word, c.answer).ok && c.answer === c.answer.toLowerCase(), `${word}: the answer is there, lower case`);
      for (const o of c.options.filter((x) => x !== c.answer)) {
        ok(!check(word, o).ok, `${word}: ${o} must not be accepted`);
        ok(one(o, c.answer) === 1, `${word}: ${o} differs in one syllable`);
      }
    }
    has(spellingChoices('nghĩ', rng).options, 'nghỉ');
    for (const word of ['mặc dù', 'bác sĩ', 'cuộc sống', 'học tập']) {
      for (let k = 0; k < 5; k++) {
        for (const o of spellingChoices(word, rng).options) {
          for (const s of syllables(o)) {
            const x = analyze(s);
            ok(!['p', 't', 'c', 'ch'].includes(x.final) || ['sắc', 'nặng'].includes(x.tone), `${word}: ${o} has an impossible tone on ${s}`);
          }
        }
      }
    }
    const sc = spellingChoices('sửa chữa', rng).options;
    has(sc, 'sữa chữa'); has(sc, 'sửa chửa');
    ok(spellingChoices('một hai ba bốn năm sáu bảy', rng) === null, 'too long: no choices, typed as usual');
    ok(spellingChoices('abc123', rng) === null && spellingChoices('', rng) === null, 'unreadable: no choices');
    seed = 7; const a = spellingChoices('bệnh viện', rng).options.join();
    seed = 7; ok(spellingChoices('bệnh viện', rng).options.join() === a, 'the same luck gives the same options');
  });

  await test('srs: FSRS schedules, previews and keeps a state the backup check accepts', () => {
    const s0 = freshState('c1', 'spell', T0);
    ok(s0.state === 0 && s0.due === T0 && s0.reps === 0 && s0.introduced === T0 && s0.id === 'c1:spell', JSON.stringify(s0));
    ok(sanitizeState(s0) !== null, 'a fresh state passes the backup check');
    const s1 = rate(s0, GOOD, T0);
    ok(s1.state === 1 && s1.due > T0 && s1.due - T0 <= 20 * MIN && s1.introduced === T0, 'new + good: a short learning step ' + JSON.stringify(s1));
    const s2 = rate(s1, GOOD, s1.due);
    ok(s2.state === 2 && s2.due - s1.due >= DAY, 'second good: graduates to days ' + JSON.stringify(s2));
    const s3 = rate(s2, GOOD, s2.due);
    ok(s3.due - s2.due > s2.due - s1.due, 'intervals grow');
    const s4 = rate(s3, AGAIN, s3.due);
    ok(s4.lapses === 1 && s4.due - s3.due <= 20 * MIN, 'a miss comes back soon, counted as a lapse');
    for (const s of [s1, s2, s3, s4]) ok(JSON.stringify(sanitizeState(s)) === JSON.stringify(s), 'state survives the backup check unchanged');
    const p = preview(s3, s3.due);
    ok(p[AGAIN] <= p[HARD] && p[HARD] <= p[GOOD] && p[GOOD] <= p[EASY] && p[AGAIN] > 0, 'previews ordered ' + JSON.stringify(p));
    ok(spanWords(90000) === '2 min' && spanWords(3 * DAY) === '3 days' && spanWords(DAY) === '1 day' && spanWords(5 * 3600000) === '5 h', 'span words');
  });

  await test('srs: new words can come from one list; started words come back whatever their list', () => {
    const tagsOf = [['sample'], ['sample'], ['Food & Eating', 'Restaurant phrases'], ['Food & Eating'], ['Time'], []];
    const cards = tagsOf.map((tags, i) => ({ id: 'c' + i, vi: 'từ ' + i, en: 'word ' + i, note: '', tags, added: T0 - DAY, order: i, source: 'test' }));
    const food = sanitizeSettings({ newPerDay: 10, newFrom: 'Food & Eating' });
    let s = buildSession({ cards, states: [], settings: food, now: T0 });
    ok(s.newFrom === 'Food & Eating' && s.newCards === 2 && s.waiting === 2, `only the list's words are new: ${s.newCards}, waiting ${s.waiting}`);
    ok(s.items.every((i) => ['c2', 'c3'].includes(i.card.id)), 'items: ' + s.items.map((i) => i.key).join());
    // a sample word due now, and a Time word started today (writing only): both still come up
    const due = { ...rate(freshState('c0', 'spell', T0 - 5 * DAY), GOOD, T0 - 5 * DAY), due: T0 - MIN };
    const today = { ...rate(freshState('c4', 'spell', T0 - 2 * MIN), GOOD, T0 - 2 * MIN), due: T0 + 9 * MIN };
    s = buildSession({ cards, states: [due, today], settings: food, now: T0 });
    ok(s.items.some((i) => i.key === 'c0:spell'), 'a due word from another list comes back');
    ok(s.items.some((i) => i.key === 'c4:mean'), 'a word started today keeps its other kind, even from another list');
    ok(s.items.some((i) => i.key === 'c2:spell') && !s.items.some((i) => i.card.id === 'c1' || i.card.id === 'c5'), 'new words still only from the list');
    s = buildSession({ cards, states: [], settings: sanitizeSettings({ newPerDay: 10, newFrom: 'gone' }), now: T0 });
    ok(s.newFrom === '' && s.newCards === 6, 'a list no card has any more: all lists again');
    const ls = lists(cards, [due, today], food);
    ok(ls.map((l) => l.tag).join('|') === 'Food & Eating|Restaurant phrases|sample|Time', 'lists by name: ' + ls.map((l) => l.tag).join('|'));
    const t = ls.find((l) => l.tag === 'Time'), sm = ls.find((l) => l.tag === 'sample');
    ok(t.words === 1 && t.waiting === 1 && sm.words === 2 && sm.waiting === 2, 'a word with a kind not yet started is still waiting');
    const both = ['spell', 'mean'].map((k) => ({ ...freshState('c3', k, T0), id: 'c3:' + k }));
    ok(lists(cards, both, food).find((l) => l.tag === 'Food & Eating').waiting === 1, 'a word started in both kinds is no longer waiting');
    ok(sanitizeSettings({ newFrom: 'Time' }).newFrom === 'Time' && sanitizeSettings({ newFrom: 'x'.repeat(41) }).newFrom === '' && sanitizeSettings({ newFrom: 3 }).newFrom === '', 'the list setting: text of a tag’s length only');
  });

  await test('srs: a session is due cards first, then today’s new cards, within the daily limit', () => {
    const cards = Array.from({ length: 15 }, (_, i) => ({ id: 'c' + i, vi: 'từ ' + i, en: 'word ' + i, note: '', tags: [], added: T0 - DAY, order: i, source: 'test' }));
    const settings = sanitizeSettings({ newPerDay: 10 });
    let s = buildSession({ cards, states: [], settings, now: T0 });
    ok(s.newCards === 10 && s.due === 0 && s.items.length === 20, `10 new cards, both kinds: ${s.newCards} / ${s.items.length}`);
    ok(s.items[0].kind === 'spell' && s.items[0].card.id === 'c0' && s.items[10].kind === 'mean', 'writing first, in card order, then meaning');
    // 4 cards started today (writing only), 1 older card due now
    const today = cards.slice(0, 4).map((c) => ({ ...rate(freshState(c.id, 'spell', T0), GOOD, T0), due: T0 + 9 * MIN }));
    const old = { ...rate(freshState('c14', 'spell', T0 - 5 * DAY), EASY, T0 - 5 * DAY), due: T0 - MIN };
    s = buildSession({ cards, states: [...today, old], settings, now: T0 });
    ok(s.due === 1 && s.items[0].key === 'c14:spell', 'the due card comes first');
    const kinds = s.items.map((i) => i.kind).join(' ');
    ok(!/mean.*spell/.test(kinds), 'all writing items before any meaning item: ' + kinds);
    ok(s.newCards === 10, 'cards started today count toward the 10: ' + s.newCards);
    ok(!s.items.some((i) => i.key === 'c0:spell') && s.items.some((i) => i.key === 'c0:mean'), 'a started card still brings its other kind');
    s = buildSession({ cards, states: [], settings: sanitizeSettings({ newPerDay: 3, mean: false }), now: T0 });
    ok(s.items.length === 3 && s.items.every((i) => i.kind === 'spell'), 'limit and kinds follow the settings');
    const items = [1, 2, 3, 4, 5].map((n) => ({ key: 'k' + n }));
    const back = requeue(items, { key: 'x' }, { due: T0 + MIN }, T0);
    ok(back.length === 6 && back[3].key === 'x', 'due again soon: back in the session a few cards later');
    ok(requeue(items, { key: 'x' }, { due: T0 + DAY }, T0).length === 5, 'due another day: not back today');
    ok(nextDue([{ kind: 'spell', due: 5 }, { kind: 'mean', due: 3 }], settings) === 3, 'next due');
    const sl = slips([{ at: T0, mistakes: ['tone:hỏi/ngã', 'mark:a/â'] }, { at: T0, mistakes: ['tone:hỏi/ngã'] }, { at: T0 - 30 * DAY, mistakes: ['nomarks'] }], T0);
    ok(sl.length === 2 && sl[0].code === 'tone:hỏi/ngã' && sl[0].n === 2, 'slips: last 7 days, most frequent first');
    const night = new Date(2026, 0, 10, 2, 0).getTime();
    ok(dayStart(night) === new Date(2026, 0, 9, 3, 0).getTime() && dayStart(T0) === new Date(2026, 0, 10, 3, 0).getTime(), 'a day starts at 3 am');
  });

  await test('csv: reads quoted, tab and semicolon files, finds the columns, round-trips', () => {
    const rows = parseCsv('\uFEFFvi,en\r\n"a, b","say ""hi"""\r\n\r\nc,"two\nlines"\n');
    ok(rows.length === 3 && rows[1][0] === 'a, b' && rows[1][1] === 'say "hi"' && rows[2][1] === 'two\nlines', JSON.stringify(rows));
    ok(parseCsv('vi\ten\nxin chào\thello').length === 2 && parseCsv('vi\ten\nxin chào\thello')[1][1] === 'hello', 'tabs');
    ok(parseCsv('vi;en\nbạn;friend')[1][1] === 'friend', 'semicolons');
    const a = cardsFromCsv('Section,Vietnamese,English,Notes\nFood,phở,noodle soup,"Hà Nội"\nFood,,empty,\n');
    ok(a.header && a.cards.length === 1 && a.skipped === 1, JSON.stringify(a));
    ok(a.cards[0].vi === 'phở' && a.cards[0].en === 'noodle soup' && a.cards[0].note === 'Hà Nội' && a.cards[0].tags.join() === 'Food', 'columns by name');
    const b = cardsFromCsv('xin chào,hello\ncảm ơn,thank you');
    ok(!b.header && b.cards.length === 2 && b.cards[0].vi === 'xin chào', 'no header: columns in order');
    const plan = planImport([{ vi: 'Phở' }], [{ vi: 'phở' }, { vi: 'bún' }, { vi: 'bún ' }]);
    ok(plan.add.length === 1 && plan.dupes === 2, 'duplicates skipped (case, spaces)');
    // A word already here joins the file's lists; meaning, note and id stay; a repeat in the file adds its tags too.
    const mine = [
      { id: 'a', vi: 'bác sĩ', en: 'doctor (mine)', note: 'n', tags: ['Health'] },
      { id: 'b', vi: 'cảm ơn', en: 'thanks', note: '', tags: ['Top 1000'] },
      { id: 'c', vi: 'phở', en: 'noodle soup', note: '', tags: [] },
    ];
    const file = [
      { vi: 'Bác sĩ', en: 'doctor', note: '', tags: ['Top 1000'] },
      { vi: 'cảm ơn', en: 'thank you', note: '', tags: ['Top 1000'] },
      { vi: 'nhà', en: 'house', note: '', tags: ['Top 1000'] },
      { vi: 'nhà ', en: 'home', note: '', tags: ['Home'] },
      { vi: 'phở', en: '', note: '', tags: [] },
    ];
    const p2 = planImport(mine, file);
    ok(p2.add.length === 1 && p2.add[0].vi === 'nhà' && p2.add[0].en === 'house' && p2.add[0].tags.join() === 'Top 1000,Home', 'new word keeps the first row, gets every row’s tags ' + JSON.stringify(p2.add));
    ok(p2.dupes === 4, 'dupes counted ' + p2.dupes);
    ok(p2.tagged.length === 1 && p2.tagged[0].id === 'a' && p2.tagged[0].en === 'doctor (mine)' && p2.tagged[0].note === 'n'
      && p2.tagged[0].tags.join() === 'Health,Top 1000', 'only a card whose tags grew is updated, and only its tags ' + JSON.stringify(p2.tagged));
    ok(mine[0].tags.join() === 'Health', 'the cards passed in are not changed');
    const full = [{ id: 'f', vi: 'một', tags: Array.from({ length: 20 }, (_, i) => `t${i}`) }];
    ok(planImport(full, [{ vi: 'một', tags: ['Top 1000'] }]).tagged.length === 0, 'a card with 20 tags already gets no more');
    const cards = [{ vi: 'bánh mì', en: 'bread, sandwich', note: 'say "mì"', tags: ['food', 'street'] }];
    const back = cardsFromCsv(toCsv(cards)).cards[0];
    ok(back.vi === 'bánh mì' && back.en === 'bread, sandwich' && back.note === 'say "mì"' && back.tags.join() === 'food,street', 'export → import ' + JSON.stringify(back));
  });

  await test('csv: an exported cell never starts a spreadsheet formula, and reads back unchanged', () => {
    const risky = ['=1+1', '+84 90', '-5', '@SUM(A1)', '=cmd|\' /C calc\'!A0', "'=kept", "''-kept", '=HYPERLINK("x","y"), z'];
    const cards = risky.map((x, i) => ({ vi: 'từ ' + i, en: x, note: x, tags: [x.replace(/[,;]/g, ''), 'b'] }));
    cards.push({ vi: '=A1', en: "'plain", note: 'a = b', tags: [] });
    const csv = toCsv(cards);
    const rows = parseCsv(csv).slice(1);
    ok(rows.length === cards.length, 'one row per card');
    for (const r of rows) for (const f of r) ok(!/^[=+\-@\t\r\n]/.test(f), 'a cell that would run as a formula: ' + f);
    ok(rows[0][1] === "'=1+1" && rows[5][1] === "''=kept", 'one apostrophe in front: ' + rows[0][1] + ' ' + rows[5][1]);
    ok(rows[8][0] === "'=A1" && rows[8][1] === "'plain" && rows[8][2] === 'a = b', 'only cells that start like a formula are touched');
    const back = cardsFromCsv(csv).cards;
    ok(back.length === cards.length, 'all read back');
    back.forEach((b, i) => ok(b.vi === cards[i].vi && b.en === cards[i].en && b.note === cards[i].note && b.tags.join('|') === cards[i].tags.join('|'), 'reads back unchanged: ' + JSON.stringify(b)));
  });

  await test('srs: dates from a wrong clock or a hand-made backup never stop practice or count as today', () => {
    const base = { ...rate(rate(freshState('c1', 'spell', T0 - 9 * DAY), GOOD, T0 - 9 * DAY), GOOD, T0 - 8 * DAY), due: T0 - MIN };
    for (const s of [{ ...base, last_review: T0 + 400 * DAY }, { ...base, last_review: 8.64e15, due: 8.64e15 }, { ...base, last_review: -8.64e15, due: -8.64e15 }, { ...base, stability: 0, difficulty: 0 }]) {
      ok(sanitizeState(s), 'the backup check lets it in, so practice must cope: ' + JSON.stringify(s));
      const p = preview(s, T0);
      ok([AGAIN, HARD, GOOD, EASY].every((r) => Number.isFinite(p[r]) && p[r] > 0), 'previews: ' + JSON.stringify(p));
      for (const r of [AGAIN, HARD, GOOD, EASY]) {
        const n = rate(s, r, T0);
        ok(n.due > T0 && sanitizeState(n), 'answering gives a state that is due later and restores from a backup: ' + JSON.stringify(n));
      }
    }
    const cards = Array.from({ length: 5 }, (_, i) => ({ id: 'c' + i, vi: 'từ ' + i, en: '', note: '', tags: [], added: T0 - DAY, order: i, source: 'test' }));
    const settings = sanitizeSettings({ newPerDay: 3, mean: false });
    const ahead = ['x1', 'x2', 'x3', 'c4'].map((id) => ({ ...freshState(id, 'spell', T0 + 400 * DAY), due: T0 + 500 * DAY }));
    const s = buildSession({ cards, states: ahead, log: [{ at: T0 + 400 * DAY, mistakes: [] }, { at: T0 - MIN, mistakes: [] }], settings, now: T0 });
    ok(s.newCards === 3 && s.items.length === 3, `states dated in the future don't use up today's new cards: ${s.newCards}`);
    ok(s.doneToday === 1, 'answers dated in the future are not "answered today": ' + s.doneToday);
    ok(slips([{ at: T0 + 400 * DAY, mistakes: ['nomarks'] }], T0).length === 0, 'nor slips of the last 7 days');
  });

  await test('records: settings, cards, states and log entries are checked field by field', () => {
    const s = sanitizeSettings({ newPerDay: 500, spell: false, mean: false, sayPrompt: 'yes', extra: 1 });
    ok(s.newPerDay === 100 && s.spell === true && s.sayPrompt === true && !('extra' in s), 'clamped, one kind kept on, wrong types dropped ' + JSON.stringify(s));
    ok(sanitizeSettings({ newPerDay: 7.6 }).newPerDay === 8 && sanitizeSettings({ newPerDay: NaN }).newPerDay === 10, 'whole numbers');
    ok(sanitizeSettings({ theme: 'dark' }).theme === 'dark' && sanitizeSettings({ theme: 'purple' }).theme === 'system', 'theme only from its list');
    const c = sanitizeCard({ id: 'a1', vi: '  Xin chào ', en: 'hi', tags: 'x, y; x', added: 1, order: 2, extra: 'no' });
    ok(c && c.vi === 'Xin chào' && c.tags.join() === 'x,y' && !('extra' in c) && c.note === '', JSON.stringify(c));
    ok(!sanitizeCard({ id: 'a1', vi: '', added: 1 }) && !sanitizeCard({ id: '<x>', vi: 'a', added: 1 }) && !sanitizeCard({ id: 'a', vi: 'a', added: 'today' }), 'bad cards refused');
    ok(cleanTags(Array.from({ length: 30 }, (_, i) => 't' + i)).length === 20, 'at most 20 tags');
    const st = freshState('a1', 'mean', 5);
    ok(!sanitizeState({ ...st, id: 'a1:other' }) && !sanitizeState({ ...st, card: 'b' }) && !sanitizeState({ ...st, state: 9 }) && !sanitizeState({ ...st, due: 'soon' }), 'bad states refused');
    const l = sanitizeLog({ id: 'l1', key: 'a1:spell', at: 5, rating: 1, mistakes: ['tone:hỏi/ngã', 5, 'x'.repeat(50)], answer: 'nghỉ', more: 1 });
    ok(l && l.mistakes.join() === 'tone:hỏi/ngã' && !('more' in l), JSON.stringify(l));
    ok(!sanitizeLog({ id: 'l1', key: 'a1:spell', at: 5, rating: 7 }) && !sanitizeLog({ id: 'l1', key: 'a1', at: 5, rating: 1 }), 'bad log entries refused');
    // names every object has (constructor, __proto__…) are plain text here, as ids and as slip codes
    const odd = JSON.parse('{"id":"__proto__","vi":"a","added":1,"__proto__":{"en":"from the prototype","note":"x"},"constructor":{"prototype":{"note":"x"}}}');
    const oc = sanitizeCard(odd);
    ok(oc && oc.id === '__proto__' && oc.en === '' && oc.note === '' && Object.keys(oc).join() === 'id,vi,en,note,tags,added,order,source' && {}.en === undefined, JSON.stringify(oc));
    for (const code of ['constructor', 'constructor:a/b', '__proto__:x', 'toString', 'hasOwnProperty:y']) {
      ok(typeof codeLabel(code) === 'string' && !/function|\[object/.test(codeLabel(code)), 'slip code shown as plain text: ' + codeLabel(code));
    }
    ok(sanitizeSettings(JSON.parse('{"__proto__":{"newPerDay":99},"theme":["dark"],"newPerDay":"5"}')).newPerDay === 10, 'settings: own keys of the right type only');
  });

  await test('sample words: every card is valid and checks as right against itself', () => {
    ok(SAMPLE.length === 30, 'thirty words');
    for (const [vi, en] of SAMPLE) {
      ok(sanitizeCard({ id: 's', vi, en, added: 1 }), 'valid card: ' + vi);
      for (const v of variants(vi)) {
        ok(syllables(v).every((s) => analyze(s).ok), 'every syllable reads: ' + v);
        ok(check(vi, v).ok, 'right against itself: ' + v);
      }
    }
  });

  await test('voice: only a Vietnamese voice on this device is used, never an online one', () => {
    const online = { name: 'Online', lang: 'vi-VN', localService: false };
    const local = { name: 'Local', lang: 'vi-VN', localService: true };
    ok(pickVoice([online, { name: 'E', lang: 'en-US', localService: true }]) === null, 'no on-device Vietnamese voice → none');
    ok(pickVoice([online, local]) === local, 'the on-device one');
    ok(pickVoice([{ name: 'X', lang: 'vi', localService: true }]).name === 'X' && pickVoice(null) === null, 'plain "vi" works; nothing given → none');
  });

  await test('voice 0.8.1: a picked voice, else the best quality on this device; online voices never', () => {
    const v = (name, voiceURI, lang = 'vi-VN', localService = true) => ({ name, voiceURI, lang, localService });
    const linh = v('Linh', 'com.apple.voice.compact.vi-VN.Linh');
    const linhPlus = v('Linh', 'com.apple.voice.enhanced.vi-VN.Linh');
    const siri = v('Voice 3', 'com.apple.siri.vi-VN.3');
    const web = v('Google tiếng Việt', 'Google tiếng Việt', 'vi-VN', false);
    const en = v('Samantha', 'com.apple.voice.compact.en-US.Samantha', 'en-US');
    const all = [web, linh, siri, linhPlus, en];
    const { onDevice, online } = viVoices(all);
    ok(onDevice.map((x) => x.voiceURI).join() === [linh, siri, linhPlus].map((x) => x.voiceURI).join() && online.length === 1 && online[0] === web, 'on-device Vietnamese in the browser’s order; online counted apart; English left out');
    ok(voiceQuality(linh) === 0 && voiceQuality(linhPlus) === 1 && voiceQuality(v('Linh (Premium)', 'x')) === 2, 'Enhanced and Premium from the id or the name');
    ok(pickVoice(all) === linhPlus, 'automatic: the Enhanced voice over the plain ones');
    ok(pickVoice(all, siri.voiceURI) === siri && pickVoice(all, linh.voiceURI) === linh, 'a picked voice is used when it is here');
    ok(pickVoice(all, web.voiceURI) === linhPlus, 'an online voice is never used, even if picked');
    ok(pickVoice(all, 'gone') === linhPlus && pickVoice([web, en], siri.voiceURI) === null, 'a picked voice that isn’t here → automatic; no on-device voice → none');
    ok(pickVoice([v('A', 'a', 'vi'), v('B', 'b', 'vi-VN')]).name === 'B' && pickVoice([v('A', 'a.enhanced', 'vi'), v('B', 'b', 'vi-VN')]).name === 'A', 'same quality → vi-VN first; quality beats vi-VN');
    ok(sanitizeSettings({}).voice === '' && sanitizeSettings({ voice: siri.voiceURI }).voice === siri.voiceURI, 'the voice setting is kept');
    ok(sanitizeSettings({ voice: 'x'.repeat(301) }).voice === '' && sanitizeSettings({ voice: 3 }).voice === '', 'too long or not text → automatic');
  });

  await test('backup: every store round-trips through throwaway databases; device-only keys and junk stay out', async () => {
    ok(Object.keys(SANITIZE).sort().join() === Object.keys(STORES).sort().join(), 'each store in db.js needs a check in io.js SANITIZE, so backups hold it');
    const a = makeDb(APP + '-test-a'), b = makeDb(APP + '-test-b');
    try {
      await a.destroy(); await b.destroy(); // start clean if an earlier run stopped half-way
      const card = sanitizeCard({ id: 't1', vi: 'bánh mì', en: 'bread', tags: ['food'], added: T0, order: 1 });
      const state = rate(freshState('t1', 'spell', T0), GOOD, T0);
      await a.batch([{ store: 'cards', put: card }, { store: 'states', put: state }, { store: 'log', put: { id: 'l1', key: 't1:spell', at: T0, rating: 3, mistakes: [], answer: 'bánh mì' } }]);
      await a.setKv('settings', { ...sanitizeSettings(null), newPerDay: 5 });
      await a.setKv('lastBackup', { at: 1 });
      await a.setKv('cloud', { repo: 'o/r', key: 'github_pat_' + 'k'.repeat(40) });
      const file = makeBackup(await a.dump());
      ok(!file.includes('lastBackup') && !file.includes('github_pat_'), 'device-only keys (lastBackup, the cloud key) are left out of the file');
      const back = readBackup(file);
      ok(back.count === 4 && back.skipped === 0, `count ${back.count} (card, state, log, settings), skipped ${back.skipped}`);
      await b.load(back.stores);
      ok((await b.get('cards', 't1')).vi === 'bánh mì', 'card restored');
      ok(JSON.stringify(await b.get('states', 't1:spell')) === JSON.stringify(state), 'state restored exactly');
      ok((await b.all('log')).length === 1 && (await b.getKv('settings')).newPerDay === 5, 'log and settings restored');
      ok((await b.getKv('lastBackup')) === null, 'lastBackup describes the old device: not restored');
      await b.batch([{ store: 'cards', del: 't1' }, { store: 'states', del: 't1:spell' }]);
      ok((await b.all('cards')).length === 0 && (await b.all('states')).length === 0, 'batch delete');

      for (const bad of ['', 'not json', '{}', 'null', JSON.stringify({ kind: 'other-backup', stores: {} })]) throws(() => readBackup(bad), 'refused: ' + bad);
      for (const format of [undefined, '1', 0, 1.5, BACKUP_FORMAT + 1]) throws(() => readBackup(JSON.stringify({ kind: BACKUP_KIND, format, stores: {} })), 'refused: format ' + format);
      throws(() => readBackup('['.repeat(200000) + ']'.repeat(200000)), 'a deeply nested file is refused, not a crash');
      ok(readBackup(JSON.stringify({ kind: BACKUP_KIND, format: 1, stores: { cards: { length: 5 }, states: 'x', log: null } })).count === 0, 'stores that are not lists hold nothing');
      const r = readBackup(JSON.stringify({ kind: BACKUP_KIND, format: 1, stores: {
        cards: [{ ...card, extra: 'dropped' }, { ...card, id: '<bad id>' }, { ...card, vi: '' }, null],
        states: [state, { ...state, stability: 'high' }],
        log: [{ id: 'x', key: 'nope', at: 1, rating: 1 }],
        kv: [['settings', { newPerDay: 'many', other: 1 }], ['__proto__', {}], ['lastBackup', { at: 1 }]],
        unknown: [{ id: 'z' }],
      } }));
      ok(r.stores.cards.length === 1 && !('extra' in r.stores.cards[0]) && r.stores.states.length === 1 && r.stores.log.length === 0, 'only good records, rebuilt field by field');
      ok(r.stores.kv.length === 1 && r.stores.kv[0][1].newPerDay === 10 && !('other' in r.stores.kv[0][1]), 'settings: known keys of the right type only');
      ok(!('unknown' in r.stores) && r.skipped === 7, 'unknown stores ignored; skipped ' + r.skipped);
    } finally { await a.destroy(); await b.destroy(); }
  });

  await test('swipe: a tap flips, a long sideways drag rates, short or up-and-down drags do nothing', () => {
    ok(swipeVerdict(0, 0) === 'tap' && swipeVerdict(TAP_MAX - 1, -(TAP_MAX - 1)) === 'tap', 'small moves are taps');
    ok(swipeVerdict(SWIPE_MIN, 5) === 'right' && swipeVerdict(-SWIPE_MIN - 40, 20) === 'left', 'past the line, mostly sideways');
    ok(swipeVerdict(SWIPE_MIN - 1, 0) === null, 'short of the line: snap back');
    ok(swipeVerdict(SWIPE_MIN + 20, SWIPE_MIN + 20) === null && swipeVerdict(5, 200) === null, 'diagonal or vertical: not a swipe');
    const el = h('div', {}, h('button', { type: 'button' }, 'b'));
    document.body.append(el);
    const seen = [];
    let on = true;
    const stop = watchSwipe(el, {
      enabled: () => on, onTap: () => seen.push('tap'), onDrag: (dx) => seen.push('drag'),
      onCancel: () => seen.push('cancel'), onSwipe: (d) => seen.push(d),
    });
    const fire = (type, x, y, target = el) => target.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX: x, clientY: y, bubbles: true }));
    const drag = (pts, target) => { fire('pointerdown', 100, 100, target); for (const [x, y] of pts.slice(0, -1)) fire('pointermove', x, y, target); const [x, y] = pts[pts.length - 1]; fire('pointerup', x, y, target); };
    try {
      drag([[102, 101]]);
      ok(seen.join() === 'tap', 'tap: ' + seen.join());
      seen.length = 0;
      drag([[140, 102], [200, 105], [200, 105]]);
      ok(seen[0] === 'drag' && seen[seen.length - 1] === 'right' && !seen.includes('tap'), 'swipe right: ' + seen.join());
      seen.length = 0;
      drag([[60, 100], [-10, 98], [-10, 98]]);
      ok(seen[seen.length - 1] === 'left', 'swipe left: ' + seen.join());
      seen.length = 0;
      drag([[130, 100], [150, 100], [150, 100]]);
      ok(seen[seen.length - 1] === 'cancel' && !seen.includes('right'), 'short drag snaps back: ' + seen.join());
      seen.length = 0;
      drag([[102, 160], [103, 260], [103, 260]]);
      ok(seen.length === 0, 'up-and-down is left to the page: ' + seen.join());
      drag([[300, 100], [300, 100]], el.querySelector('button'));
      ok(seen.length === 0, 'a press on a button is left alone: ' + seen.join());
      on = false;
      drag([[300, 100], [300, 100]]);
      ok(seen.length === 0, 'not watched while switched off');
      on = true;
      stop();
      drag([[300, 100], [300, 100]]);
      ok(seen.length === 0, 'stop() stops watching');
    } finally { el.remove(); }
  });

  // A made-up deck for the study tests, and a repeatable "random" (so a shuffle can be checked).
  const seeded = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const deck = (n, tag = 'A') => Array.from({ length: n }, (_, i) => ({ id: 'w' + i, vi: 'từ ' + i, en: 'word ' + i, note: '', tags: i % 2 ? [tag, 'B'] : [tag], added: T0, order: i, source: 'test' }));
  const both = sanitizeSettings({});
  const mastered = (id, kind) => rate(rate(freshState(id, kind, T0), GOOD, T0), GOOD, T0 + MIN);

  await test('study: two right answers in a row take a new word past its learning steps; sets count new, learning, mastered', () => {
    let s = freshState('w0', 'spell', T0);
    s = rate(s, GOOD, T0);
    ok(s.state !== REVIEW, 'one right answer: still learning (state ' + s.state + ')');
    s = rate(s, GOOD, T0 + MIN);
    ok(s.state === REVIEW, 'two right answers: past the learning steps (state ' + s.state + ', REVIEW = ' + REVIEW + ')');
    let a = rate(rate(freshState('w0', 'mean', T0), GOOD, T0), AGAIN, T0 + MIN);
    a = rate(a, GOOD, T0 + 2 * MIN);
    ok(a.state !== REVIEW, 'after a miss, one right answer is not enough (state ' + a.state + ')');
    ok(rate(a, GOOD, T0 + 12 * MIN).state === REVIEW, 'two in a row after the miss are');

    const cards = deck(6);
    const byId = new Map([['w0:spell', mastered('w0', 'spell')], ['w0:mean', mastered('w0', 'mean')], ['w1:spell', mastered('w1', 'spell')], ['w2:mean', rate(freshState('w2', 'mean', T0), GOOD, T0)]]);
    ok(wordStatus(cards[0], byId, ['spell', 'mean']) === 'mastered', 'both ways mastered');
    ok(wordStatus(cards[1], byId, ['spell', 'mean']) === 'learning', 'one way mastered, the other not started: learning');
    ok(wordStatus(cards[1], byId, ['spell']) === 'mastered', 'with Meaning switched off, Writing alone decides');
    ok(wordStatus(cards[2], byId, ['spell', 'mean']) === 'learning' && wordStatus(cards[3], byId, ['spell', 'mean']) === 'new', 'learning and new');
    const p = progress(cards, byId, ['spell', 'mean']);
    ok(p.words === 6 && p.mastered === 1 && p.learning === 2 && p.new === 3, 'progress ' + JSON.stringify(p));

    const sets = studySets([...cards, { ...cards[0], id: 'z', vi: 'zz', tags: ['Ăn uống'], order: 9 }], [...byId.values()], both);
    ok(sets[0].tag === '' && sets[0].words === 7, 'All words first, every card counted');
    ok(sets.map((x) => x.tag).join('|') === '|A|Ăn uống|B', 'then the lists by name: ' + sets.map((x) => x.tag).join('|'));
    const b = sets.find((x) => x.tag === 'B');
    ok(b.words === 3 && b.mastered === 0 && b.learning === 1 && b.new === 2, 'a word in two lists counts in both: ' + JSON.stringify(b));
    ok(setCards([...cards].reverse(), 'B').map((c) => c.id).join() === 'w1,w3,w5' && setCards(cards, '').length === 6, 'a set’s cards in deck order; no tag = all');
    const sh = shuffled(cards, seeded(7)).map((c) => c.id);
    ok(sh.slice().sort().join() === cards.map((c) => c.id).sort().join() && sh.join() !== cards.map((c) => c.id).join(), 'a shuffle keeps every card once: ' + sh.join());
  });

  await test('study: Learn rounds take words under way first, ask what isn’t mastered, and end when a set is mastered', () => {
    const cards = deck(10);
    let r = learnRound(cards, new Map(), both);
    ok(r.words === ROUND && r.left === 10, `a round is ${ROUND} words: ${r.words}, ${r.left} left`);
    ok(r.items.length === 2 * ROUND && r.items.slice(0, ROUND).every((i) => i.kind === 'spell') && r.items.slice(ROUND).every((i) => i.kind === 'mean'), 'writing first, then meaning');
    ok(r.items.every((i) => i.state === null) && r.items[0].card.id === 'w0', 'new words in deck order');
    const byId = new Map([['w8:spell', rate(freshState('w8', 'spell', T0), GOOD, T0)], ['w0:spell', mastered('w0', 'spell')], ['w0:mean', mastered('w0', 'mean')], ['w1:spell', mastered('w1', 'spell')]]);
    r = learnRound(cards, byId, both, 3);
    ok(r.left === 9 && r.words === 3, 'mastered words leave the rounds: ' + JSON.stringify({ left: r.left, words: r.words }));
    const keys = r.items.map((i) => i.key);
    ok(keys.includes('w1:mean') && !keys.includes('w1:spell'), 'a way already mastered is not asked again: ' + keys.join());
    ok(keys.join() === 'w8:spell,w2:spell,w1:mean,w8:mean,w2:mean', 'words under way (w1, w8) first, then new (w2), writing before meaning: ' + keys.join());
    ok(r.items.find((i) => i.key === 'w8:spell').state.state !== REVIEW && r.items.find((i) => i.key === 'w2:spell').state === null, 'each item carries its saved state, or null when new');
    ok(learnRound(cards, byId, sanitizeSettings({ mean: false }), 3).items.every((i) => i.kind === 'spell'), 'Meaning switched off: writing only');
    const all = new Map(cards.flatMap((c) => [[`${c.id}:spell`, mastered(c.id, 'spell')], [`${c.id}:mean`, mastered(c.id, 'mean')]]));
    r = learnRound(cards, all, both);
    ok(r.items.length === 0 && r.left === 0, 'a mastered set has nothing left to learn');
  });

  await test('study: "pick the meaning" offers distinct meanings, without spelling hints, and needs something to mix in', () => {
    ok(meaningText('thank you [cả…]') === 'thank you' && meaningText(' fast  [nh…] ') === 'fast' && meaningText('') === '', 'hints in brackets are dropped');
    const pool = [
      { id: 'a', en: 'thank you [cả…]' }, { id: 'b', en: 'Thank you [cá…]' }, { id: 'c', en: 'house' }, { id: 'd', en: '' },
      { id: 'e', en: 'to eat' }, { id: 'f', en: 'house' }, { id: 'g', en: 'water' }, { id: 'h', en: 'rice' },
    ];
    for (let seed = 1; seed < 30; seed++) {
      const m = meaningChoices(pool[0], pool, seeded(seed));
      ok(m && m.answer === 'thank you' && m.options.includes('thank you'), 'the answer is offered, without its hint');
      ok(m.options.length === 4 && new Set(m.options.map((o) => o.toLowerCase())).size === 4, 'four, no two alike: ' + m.options.join(' | '));
      ok(!m.options.includes(''), 'never an empty one');
    }
    ok(meaningChoices({ id: 'x', en: '' }, pool) === null, 'no meaning on the card: no choice');
    ok(meaningChoices(pool[2], [pool[2], pool[5]]) === null, 'nothing different to mix in: no choice');
    const two = meaningChoices(pool[2], [pool[2], pool[4]], seeded(3));
    ok(two && two.options.length === 2, 'a small set gives fewer options');
  });

  await test('study: Flashcards sort into Know and Still learning, go round the pile, and take back one sort', () => {
    const cards = deck(4);
    let f = flashStart(cards);
    ok(flashCard(f).id === 'w0' && !flashDone(f), 'deck order unless shuffled');
    ok(flashStart(cards, true, seeded(5)).order.map((c) => c.id).sort().join() === 'w0,w1,w2,w3', 'shuffled: every card once');
    f = flashAnswer(flashAnswer(flashAnswer(f, true), false), true);
    ok(f.know.join() === 'w0,w2' && f.still.join() === 'w1' && flashCard(f).id === 'w3', 'sorted so far');
    f = flashUndo(f);
    ok(f.know.join() === 'w0' && flashCard(f).id === 'w2' && !f.last, 'undo: the card shows again and leaves its pile');
    ok(flashUndo(f) === f, 'one step only');
    f = flashAnswer(flashAnswer(f, false), false);
    ok(flashDone(f) && f.still.join() === 'w1,w2,w3' && flashAnswer(f, true) === f, 'end of the pile');
    f = flashKeepGoing(f);
    ok(f.order.map((c) => c.id).join() === 'w1,w2,w3' && f.i === 0 && f.still.length === 0 && f.know.join() === 'w0', 'keep going: the Still learning pile only; Know keeps counting');
    f = flashAnswer(flashAnswer(flashAnswer(f, true), true), false);
    ok(f.know.length + f.still.length === 4 && flashKeepGoing(f).order.length === 1, 'every card is in one pile at the end');
    ok(sanitizeSettings({ flashFront: 'en', flashShuffle: true }).flashFront === 'en' && sanitizeSettings({ flashFront: 'fr' }).flashFront === 'vi'
      && sanitizeSettings({ flashShuffle: 'yes' }).flashShuffle === false, 'Flashcards settings: front side from its list, shuffle a yes/no');
  });

  await test('study 0.8.0: Practice again goes over started words weakest first, and missed words come back first', () => {
    const cards = deck(6);
    const weak = (id, kind) => rate(freshState(id, kind, T0), AGAIN, T0); // a miss: the shortest memory
    const byId = new Map([
      ['w0:mean', mastered('w0', 'mean')], ['w0:spell', mastered('w0', 'spell')],
      ['w2:mean', weak('w2', 'mean')], ['w2:spell', mastered('w2', 'spell')],
      ['w4:mean', mastered('w4', 'mean')],
    ]);
    ok(byId.get('w2:mean').stability < byId.get('w0:mean').stability, 'the made-up weak word really is weaker');
    const order = practiceOrder(cards, byId, both).map((c) => c.id);
    ok(order.join() === 'w4,w2,w0', 'started words only, weakest first; w4’s Writing, never started, counts as no memory: ' + order.join());
    ok(!order.includes('w1') && !order.includes('w5'), 'never-practised words stay out');
    ok(practiceOrder(cards, byId, sanitizeSettings({ spell: false })).map((c) => c.id).join() === 'w2,w0,w4', 'Meaning only: the missed word first, equal ones in deck order');
    const meanOnly = sanitizeSettings({ spell: false });
    ok(practiceOrder(cards, new Map(), meanOnly).length === 0, 'nothing started: nothing to practise');
    const items = practiceItems([cards[2], cards[4]], byId, both);
    ok(items.map((i) => i.key).join() === 'w2:spell,w4:spell,w2:mean,w4:mean', 'each word once per kind, writing first: ' + items.map((i) => i.key).join());
    ok(items[1].state === null && items[0].state === byId.get('w2:spell'), 'each question carries its saved state (null when that way is new)');
    ok(practiceItems([cards[2]], byId, meanOnly).map((i) => i.key).join() === 'w2:mean', 'kinds switched off are not asked');
    const queue = deck(10);
    const next = practiceNext(queue, ROUND, ['w3', 'w9']).map((c) => c.id);
    ok(next.join() === 'w3,w7,w8,w9', 'a missed word in the round comes back first; one not reached yet keeps its place: ' + next.join());
    ok(practiceNext(queue.slice(0, 3), 3, []).length === 0, 'no misses in the last round: done');
  });

  await test('progress 0.9.0: reviews coming up, each day, streak, words started, and the trouble words', () => {
    const cards = deck(6);
    const meanOnly = sanitizeSettings({ spell: false });
    const sum = (xs) => xs.reduce((a, b) => a + b, 0);
    const st = (card, kind, due, introduced) => ({ ...freshState(card, kind, T0), id: `${card}:${kind}`, card, kind, due, introduced });
    const states = [
      st('w0', 'mean', T0 - 2 * DAY, T0 - 5 * DAY), // overdue: counts today
      st('w1', 'mean', T0 + 3 * 3600000, T0), // later today
      st('w2', 'mean', T0 + DAY, T0 - DAY), st('w2', 'spell', T0 + DAY, T0 - 3 * DAY), // tomorrow; Writing is off
      st('w3', 'mean', T0 + 10 * DAY, T0 - 2 * DAY), // past the days shown
      st('w9', 'mean', T0, T0), // a deleted word
    ];
    let n = 0;
    const ans = (key, at, rating, via, ms) => ({ id: 'l' + n++, key, at, rating, mistakes: [], answer: '', via, ...(ms === undefined ? {} : { ms }) });
    const log = [
      ans('w0:mean', T0 - 3600000, GOOD, 'today', 1000),
      ans('w1:mean', T0 - 30 * MIN, AGAIN, 'learn', 5000),
      ans('w1:mean', T0 - 20 * MIN, GOOD, 'practice', 4000),
      ans('w5:mean', T0 - 10 * MIN, AGAIN, 'flash'), // Still learning
      ans('w9:mean', T0 - 5 * MIN, AGAIN, 'learn'), // a deleted word
      ans('w1:mean', dayStart(T0) - 30 * MIN, AGAIN, 'today', 6000), // 2:30 am: still yesterday's study day
      ans('w2:mean', T0 - 3 * DAY, GOOD, 'today'),
      ans('w0:mean', T0 - 40 * DAY, AGAIN, 'today'), // too long ago
      ans('w4:mean', T0 + 2 * 3600000, AGAIN, 'today'), // a wrong clock: after now
    ];
    const r = report({ cards, states, log, settings: meanOnly, now: T0 });
    ok(r.coming.length === AHEAD && r.days.length === BACK, 'the days shown');
    ok(r.coming[0].day === dayStart(T0) && r.days[BACK - 1].day === dayStart(T0) && r.days[0].day === dayStart(T0 - (BACK - 1) * DAY), 'days start at 3 am');
    ok(r.coming[0].due === 2 && r.coming[1].due === 1 && sum(r.coming.map((c) => c.due)) === 3, 'due today (overdue included) and tomorrow; Writing off, later days and deleted words left out: ' + r.coming.map((c) => c.due).join());
    ok(r.coming[0].done === 3, 'done today: Today and Learn answers, not Practice or Flashcards: ' + r.coming[0].done);
    const today = r.days[BACK - 1], yesterday = r.days[BACK - 2];
    ok(today.right === 2 && today.missed === 3, 'today: every answer, Still learning as a miss: ' + JSON.stringify(today));
    ok(yesterday.missed === 1 && yesterday.right === 0 && r.days[BACK - 4].right === 1, 'a 2:30 am answer is yesterday’s');
    ok(sum(r.days.map((d) => d.right + d.missed)) === 7, 'nothing from after now or older than the days shown');
    ok(r.streak === 2, 'today and yesterday in a row (the day before had none): ' + r.streak);
    ok(r.week.answers === 7 && r.week.right === 3, 'the last 7 days: ' + JSON.stringify(r.week));
    ok(r.days[BACK - 6].started === 1 && today.started === 1 && r.days[BACK - 4].started === 1 && r.days[BACK - 3].started === 1, 'words started: each card on the first day either way was started');
    ok(sum(r.days.map((d) => d.started)) === 4, 'the deleted word isn’t counted as started');
    ok(r.words.learning === 4 && r.words.new === 2 && r.words.mastered === 0, 'words: ' + JSON.stringify(r.words));
    ok(r.missed.map((e) => `${e.card.id}:${e.n}`).join() === 'w1:2,w5:1' && r.missed[0].last === T0 - 30 * MIN, 'most missed first; deleted and old words left out: ' + r.missed.map((e) => e.card.id + ':' + e.n).join());
    ok(r.slow.length === 1 && r.slow[0].card.id === 'w1' && r.slow[0].ms === 5000 && r.slow[0].n === 3, 'slow: the median time, at ' + SLOW + ' ms or more');
    ok(troubleWords(r).map((c) => c.id).join() === 'w1,w5', 'Practice these: missed, then slow, each word once');
    const noToday = report({ cards, states, log: log.filter((l) => l.at < dayStart(T0) - 10 * MIN), settings: meanOnly, now: T0 });
    ok(noToday.streak === 1 && noToday.coming[0].done === 0, 'before today’s first answer the streak runs to yesterday: ' + noToday.streak);
    ok(report({ cards, states: [], log: [], settings: meanOnly, now: T0 }).streak === 0, 'no answers: no streak');
  });

  await test('progress 0.10.1: trouble words go by days missed, recent first; recovered words and one-off slow answers stay out', () => {
    const cards = deck(TOP + 6);
    let n = 0;
    const log = [];
    const ans = (card, daysAgo, rating, ms, min = 0) => log.push({ id: 'l' + n++, key: card + ':mean', at: T0 - daysAgo * DAY - min * MIN, rating, mistakes: [], answer: '', via: 'today', ...(ms ? { ms } : {}) });
    const list = () => report({ cards, states: [], log, settings: sanitizeSettings({ spell: false }), now: T0 });
    const ids = (r) => r.missed.map((e) => e.card.id).join();
    for (let i = 1; i <= 5; i++) ans('w0', 6, AGAIN, 0, i); // five misses in one sitting: one day
    ans('w1', 9, AGAIN); ans('w1', 5, AGAIN); // two days
    ans('w2', 9, AGAIN); ans('w2', 2, AGAIN); // two days, the latest
    ok(ids(list()) === 'w2,w1,w0', 'days missed first, then the latest: ' + ids(list()));
    ok(list().missed[2].days === 1 && list().missed[2].n === 5 && list().missed[0].days === 2, 'days and misses are both kept');
    ans('w1', 5, GOOD, 0, -5); // right later the same day: not a later day
    for (let i = 0; i < RECOVERED; i++) ans('w1', 3, GOOD, 0, i); // several right on one day: one day
    ans('w1', 2, HARD);
    ok(ids(list()) === 'w2,w1,w0', 'right on only two later days: still listed');
    ans('w1', 1, GOOD);
    ok(ids(list()) === 'w2,w0', 'right on ' + RECOVERED + ' later days: recovered, off the list: ' + ids(list()));
    ans('w1', 0, AGAIN);
    ok(ids(list()) === 'w1,w2,w0' && list().missed[0].days === 3, 'missed again: back, with its earlier days');
    ans('w3', 1, GOOD, 9000); ans('w3', 2, GOOD, 9000);
    ok(!list().slow.length, 'fewer than ' + SLOW_MIN + ' timed answers: not called slow');
    ans('w3', 3, GOOD, 9000);
    ok(list().slow.map((e) => e.card.id).join() === 'w3', SLOW_MIN + ' timed answers: slow');
    for (let i = 4; i < TOP + 6; i++) ans('w' + i, 1, AGAIN, 0, i);
    ok(list().missed.length === TOP, 'at most ' + TOP);
  });

  await test('progress 0.9.1: words known each day, rebuilt by replaying the answers; a mismatch is left out, not guessed', () => {
    const cards = deck(5);
    const meanOnly = sanitizeSettings({ spell: false });
    let n = 0;
    const log = [];
    const states = new Map();
    // answers given the way the app gives them: rate() from a new state, the same time in the log
    const give = (card, rating, at, via = 'today') => {
      const key = card + ':mean';
      log.push({ id: 'a' + String(n++).padStart(3, '0'), key, at, rating, mistakes: [], answer: '', via });
      if (via === 'practice' || via === 'flash') return; // never touch the schedule
      states.set(key, rate(states.get(key) || freshState(card, 'mean', at), rating, at));
    };
    give('w0', GOOD, T0 - 3 * DAY); give('w0', GOOD, T0 - 3 * DAY + MIN); // mastered three days ago
    give('w0', AGAIN, T0 - DAY); // forgotten yesterday: learning again
    give('w0', AGAIN, T0 - 30 * MIN, 'practice'); give('w0', GOOD, T0 - 20 * MIN, 'flash'); // not scheduled: no effect
    give('w1', GOOD, T0 - 2 * DAY); // started two days ago, still learning
    give('w3', AGAIN, T0 - 10 * MIN, 'practice'); // never scheduled: not started
    const w2 = { ...freshState('w2', 'mean', T0 - DAY), state: REVIEW, reps: 3 }; // a saved state with no answers behind it
    const all = [...states.values(), w2];
    const { steps, bad } = replay(all, log);
    ok(steps.get('w0:mean').length === 3 && steps.get('w0:mean').map((x) => x.review).join() === 'false,true,false', 'w0: learning, mastered, then forgotten: ' + JSON.stringify(steps.get('w0:mean')));
    ok(bad.size === 1 && bad.has('w2:mean'), 'no answers behind a saved state: its past is unknown');
    const tampered = all.map((s) => (s.id === 'w1:mean' ? { ...s, reps: s.reps + 1 } : s));
    ok(replay(tampered, log).bad.has('w1:mean'), 'a saved state that doesn’t match its answers is left out');
    const r = report({ cards, states: all, log, settings: meanOnly, now: T0 });
    const at = (back) => { const d = r.days[BACK - 1 - back]; return `${d.mastered}/${d.learning}`; };
    ok(at(4) === '0/0' && at(3) === '1/0' && at(2) === '1/1' && at(1) === '0/2' && at(0) === '0/2', 'mastered/learning by day, 4 days ago to today: ' + [4, 3, 2, 1, 0].map(at).join(' '));
    ok(r.unknown === 1, 'the word whose past is unknown is counted as left out');
    const both = sanitizeSettings({});
    ok(report({ cards, states: all, log, settings: both, now: T0 }).days[BACK - 1].mastered === 0, 'with Writing on too, a word needs both ways mastered');
  });

  await test('learn 0.10.0: words started today count by their first answer, from the 3 am day start', () => {
    const d0 = dayStart(T0), H = 3600000;
    const st = (card, kind, introduced) => [`${card}:${kind}`, { id: `${card}:${kind}`, card, kind, introduced }];
    const m = new Map([
      st('a', 'spell', d0 + H), st('a', 'mean', d0 - H), // started yesterday: its second kind today doesn't make it new
      st('b', 'spell', d0 + 2 * H), st('b', 'mean', d0 + 3 * H), // one word, both kinds today
      st('c', 'mean', d0), // right at the day start
      st('d', 'mean', d0 - 1), // a moment before: yesterday
      st('e', 'mean', d0 + 99 * H), // from the future (a clock change): not counted
    ]);
    ok(newToday(m, d0 + 5 * H) === 2, 'b and c: ' + newToday(m, d0 + 5 * H));
    ok(newToday(new Map(), T0) === 0, 'none');
  });

  await test('sentences 0.10.0: a card carries an example sentence; files, sync and the answer log keep it', () => {
    // where the word stands in its sentence: whole syllables, any case, either spelling
    const at = (s, vi) => { const w = findWord(s, vi); return w ? s.slice(w.at, w.at + w.len) : null; };
    ok(at('Tôi bị đau đầu.', 'Đầu') === 'đầu' && at('Đầu tôi đau.', 'đầu') === 'Đầu', 'any case: ' + at('Tôi bị đau đầu.', 'Đầu'));
    ok(at('Tin tôi đi.', 'in') === null && at('Tôi in 100 trang.', 'in') === 'in', 'whole syllables only');
    ok(at('Cám ơn con nhiều.', 'cảm ơn / cám ơn') === 'Cám ơn' && at('Anh  em tôi', 'anh em') === 'Anh  em', 'alternatives, and spaces between syllables');
    ok(at('Có (dấu) ngoặc.', '(dấu)') === '(dấu)' && at('', 'a') === null && at('abc', '') === null, 'punctuation in the word is matched as itself; empty finds nothing');
    ok(at('Tôi đi học.', 'đi học') === 'đi học' && at('Tôi đi học.', 'học đi') === null, 'a phrase in order');
    // a card keeps its sentence; a blank one adds nothing, so old cards look the same
    const c = sanitizeCard({ id: 's1', vi: 'đầu', en: 'head', ex: '  Tôi bị đau đầu. ', exEn: 'I have a headache.', added: T0 });
    ok(c.ex === 'Tôi bị đau đầu.' && c.exEn === 'I have a headache.', 'kept, trimmed: ' + JSON.stringify(c));
    const bare = sanitizeCard({ id: 's2', vi: 'mắt', en: 'eye', ex: '   ', exEn: 7, added: T0 });
    ok(!('ex' in bare) && !('exEn' in bare), 'blank or not text: left out');
    ok(sanitizeCard({ id: 's3', vi: 'a', ex: 'x'.repeat(400), added: T0 }).ex.length === 300, 'cut at 300');
    // a list file's example columns; "Example" is no longer read as the note
    const read = cardsFromCsv('vi,en,note,tags,example,example_en\nđầu,head,,Body,Tôi bị đau đầu.,I have a headache.\nmắt,eye,,Body,,\n');
    ok(read.cols.includes('ex') && read.cols.includes('exEn') && read.cards[0].ex === 'Tôi bị đau đầu.' && read.cards[0].exEn === 'I have a headache.' && read.cards[1].ex === '', 'columns read: ' + JSON.stringify(read.cards[0]));
    const old = cardsFromCsv('Vietnamese,English,Notes,Example\nnhà,house,a note,Nhà tôi nhỏ.\n');
    ok(old.cards[0].note === 'a note' && old.cards[0].ex === 'Nhà tôi nhỏ.', 'Notes stays the note, Example is the sentence: ' + JSON.stringify(old.cards[0]));
    const back = cardsFromCsv(toCsv([{ vi: 'đầu', en: 'head', note: '', tags: ['Body'], ex: '=đau đầu, "rất" đau', exEn: 'a headache' }])).cards[0];
    ok(back.ex === '=đau đầu, "rất" đau' && back.exEn === 'a headache', 'export → import, formula guard and quotes included: ' + JSON.stringify(back));
    // sync: a new or changed sentence comes in; a blank cell clears it; a file without the columns leaves it alone
    const here = [{ id: 'a', vi: 'đầu', en: 'head', note: '', tags: ['Body'], added: T0, order: 0 },
      { id: 'b', vi: 'mắt', en: 'eye', note: '', tags: ['Body'], ex: 'Mắt tôi mỏi.', exEn: 'My eyes are tired.', added: T0, order: 1 }];
    const p = planSync(here, read.cards, read.cols);
    const a = p.update.find((x) => x.id === 'a'), b = p.update.find((x) => x.id === 'b');
    ok(a && a.ex === 'Tôi bị đau đầu.' && b && !b.ex && !b.exEn && p.counts.example === 1 && p.counts.clearExample === 1, 'in and cleared: ' + JSON.stringify(p.counts));
    const none = planSync(here, cardsFromCsv('vi,en\nmắt,eye\n').cards, ['vi', 'en']);
    const nb = none.update.find((x) => x.id === 'b');
    ok(nb && nb.ex === 'Mắt tôi mỏi.' && nb.exEn === 'My eyes are tired.' && none.counts.example === 0 && none.counts.clearExample === 0, 'no example column: the sentence here stays: ' + JSON.stringify(none.counts));
    const edited = [{ ...here[0], ex: 'Đầu tôi đau quá.' }];
    const base = cardsFromCsv('vi,en,note,tags,example,example_en\nđầu,head,,Body,Tôi bị đau đầu.,I have a headache.\n').cards;
    ok(!planSync(edited, base, read.cols, base).update.length, 'cloud: a sentence edited here stays while the list’s is unchanged');
    // a big sentence update waits for a tap, like other edits; many cleared sentences too
    ok(needsReview({ counts: { example: 58, remove: 0 } }, { odd: [], cut: false }, { size: 1129 }) === 'edits'
      && needsReview({ counts: { example: 57, remove: 0 } }, { odd: [], cut: false }, { size: 1129 }) === ''
      && needsReview({ counts: { clearExample: 11, remove: 0 } }, { odd: [], cut: false }) === 'clears', 'review rules count sentences');
    // the answer log marks an answer given after the hint, and nothing else
    const e = { id: 'l1', key: 's1:mean', at: 5, rating: 2, mistakes: [], answer: '' };
    ok(sanitizeLog({ ...e, hint: true }).hint === true && !('hint' in sanitizeLog({ ...e, hint: 'yes' })) && !('hint' in sanitizeLog(e)), 'hint: true only');
  });

  await test('records 0.8.0: answers keep where, how and how long; Practice and Flashcards never count as scheduled work', () => {
    const base = { id: 'l1', key: 'a1:mean', at: 5, rating: 3, mistakes: [], answer: '' };
    const l = sanitizeLog({ ...base, via: 'practice', how: 'pick', front: 'en', ms: 2300 });
    ok(l.via === 'practice' && l.how === 'pick' && l.ms === 2300 && !('front' in l), 'front only on a Flashcards sort: ' + JSON.stringify(l));
    ok(sanitizeLog({ ...base, via: 'flash', how: 'sort', front: 'en' }).front === 'en', 'a Flashcards sort keeps its front side');
    const bad = sanitizeLog({ ...base, via: 'tv', how: 'guess', front: 'fr', ms: -1 });
    ok(bad && !('via' in bad) && !('how' in bad) && !('front' in bad) && !('ms' in bad), 'unknown values are dropped, the answer kept: ' + JSON.stringify(bad));
    ok(!('ms' in sanitizeLog({ ...base, ms: MAX_THINK + 1 })) && !('ms' in sanitizeLog({ ...base, ms: 1.5 })) && sanitizeLog({ ...base, ms: 0 }).ms === 0, 'times: whole milliseconds up to a break');
    const old = sanitizeLog(base);
    ok(Object.keys(old).join() === 'id,key,at,rating,mistakes,answer', 'an answer from before 0.8.0 reads as it was: ' + Object.keys(old).join());
    ok(VIA.join() === 'today,learn,practice,flash' && HOW.join() === 'pick,type,self,sort', 'the lists the app writes from');
    ok(scheduled({}) && scheduled({ via: 'today' }) && scheduled({ via: 'learn' }) && !scheduled({ via: 'practice' }) && !scheduled({ via: 'flash' }), 'which answers moved the schedule');
    const cards = [{ id: 'c1', vi: 'một', en: 'one', note: '', tags: [], added: T0 - DAY, order: 0, source: 'test' }];
    const log = ['today', 'learn', 'practice', 'flash', undefined].map((via, i) => ({ id: 'x' + i, at: T0 - MIN, mistakes: [], ...(via ? { via } : {}) }));
    const s = buildSession({ cards, states: [], log, settings: sanitizeSettings({}), now: T0 });
    ok(s.doneToday === 3, '"answered today" leaves out Practice again and Flashcards: ' + s.doneToday);
    // review 0.8.0: past the record cap a backup keeps the NEWEST answers (it lists them oldest first), not the oldest
    const many = Array.from({ length: 200003 }, (_, i) => ({ id: 'n' + String(i).padStart(7, '0'), key: 'a1:mean', at: 1000 + i, rating: 3, mistakes: [], answer: '' }));
    const big = readBackup(JSON.stringify({ kind: BACKUP_KIND, format: BACKUP_FORMAT, stores: { log: many } }));
    ok(big.stores.log.length === 200000 && big.skipped === 3 && big.stores.log[0].at === 1003 && big.stores.log.at(-1).at === 1000 + 200002,
      'the 3 oldest answers are left out and counted: ' + JSON.stringify({ n: big.stores.log.length, skipped: big.skipped, first: big.stores.log[0].at }));
  });

  await test('review 0.5.0: hostile tags, memory states and punctuation-only words are made safe', () => {
    const ch = (n) => String.fromCharCode(n);
    // a cut through an emoji, or a lone half from a file, never reaches a link
    const cut = cleanTags(['a'.repeat(39) + '\u{1F600}', ch(0xd800) + 'x', 'y' + ch(0xdc00)]);
    ok(cut.join('|') === 'a'.repeat(39) + '|x|y', 'lone halves dropped: ' + cut.map((t) => t.length).join(','));
    ok(cut.every((t) => { try { encodeURIComponent(t); return true; } catch { return false; } }), 'every tag can go in a link');
    ok(cleanTags(['ok' + '\u{1F600}']).join('') === 'ok' + '\u{1F600}', 'a whole emoji is kept');
    ok(wellFormed('a' + ch(0xd83d)) === 'a' && wellFormed('plain') === 'plain', 'wellFormed');
    // direction marks go, control characters become spaces, a cut never ends in a space
    const ctl = cleanTags(['a' + ch(0x202e) + 'b', 'x' + ch(10) + 'y', 'p' + ch(9) + ch(0) + 'q', ch(0x2066) + 'z' + ch(0x2069)]);
    ok(ctl.join('|') === 'ab|x y|p q|z', 'controls: ' + JSON.stringify(ctl));
    const long = cleanTags(['a'.repeat(39) + ' b']);
    ok(long[0] === 'a'.repeat(39), 'no space left at the end of a cut tag');
    const nasty = ['a'.repeat(39) + ' b', ' x ' + ch(0x202e), 'a'.repeat(39) + '\u{1F600}', 'tab' + ch(9) + 'x'];
    ok(cleanTags(cleanTags(nasty)).join('|') === cleanTags(nasty).join('|'), 'checking twice gives the same tags');
    // a memory state the scheduler would refuse doesn't come in from a backup, and one already stored can't jam practice
    const base = rate(rate(freshState('c1', 'spell', T0 - 9 * DAY), GOOD, T0 - 9 * DAY), GOOD, T0 - 8 * DAY);
    ok(sanitizeState(base) && sanitizeState(freshState('c1', 'spell', T0)), 'real states still restore');
    for (const bad of [{ difficulty: 0.5 }, { stability: 0.0005 }, { stability: 0, difficulty: 5 }, { difficulty: 11 }, { stability: 3, difficulty: 0 }]) {
      const s = { ...base, ...bad };
      ok(!sanitizeState(s), 'a backup can\'t bring in ' + JSON.stringify(bad));
      let n = null, p = null;
      try { n = rate(s, GOOD, T0); p = preview(s, T0); } catch (e) { ok(false, 'stored ' + JSON.stringify(bad) + ' throws: ' + e.message); continue; }
      ok(n.due > T0 && Number.isFinite(n.due) && sanitizeState(n), 'answering it starts it over: ' + JSON.stringify(bad));
      ok([AGAIN, HARD, GOOD, EASY].every((r) => Number.isFinite(p[r]) && p[r] > 0), 'its previews are times');
    }
    // a word that is only punctuation matches only the same text
    const here = [{ id: 'p1', vi: '…', en: '', note: '', tags: ['Old'], added: T0, order: 0, source: 'test' }];
    const plan = planImport(here, [{ vi: '?!', en: '', note: '', tags: ['New'] }, { vi: '…', en: '', note: '', tags: ['New'] }]);
    ok(plan.add.length === 1 && plan.add[0].vi === '?!' && plan.dupes === 1 && plan.tagged.length === 1 && plan.tagged[0].tags.join('|') === 'Old|New', 'punctuation-only words: ' + JSON.stringify(plan));
  });

  await test('sync: a list file adds new words, updates words here, keeps history and order, and deletes nothing unmarked', () => {
    const card = (id, vi, en, tags, order, note = '') => ({ id, vi, en, note, tags, added: T0, order, source: 'test' });
    const here = [card('a', 'ăn', 'to eat', ['A'], 0), card('b', 'xin chào', 'hi', ['A', 'B'], 1), card('c', 'tự gõ', 'typed here', ['C'], 2)];
    const file = cardsFromCsv('vi,en,note,tags\nXin chào,hello,said to elders,"B; D"\nnhà,house,,D\năn,to eat,,A\nnhà,,,E\n').cards;
    const p = planSync(here, file);
    ok(p.add.length === 1 && p.add[0].vi === 'nhà' && p.add[0].order === 1 && p.add[0].tags.join('|') === 'D|E' && p.add[0].en === 'house', 'one new word, in file order, with every row\'s lists: ' + JSON.stringify(p.add));
    const b = p.update.find((c) => c.id === 'b');
    ok(b && b.vi === 'Xin chào' && b.en === 'hello' && b.note === 'said to elders' && b.tags.join('|') === 'B|D' && b.order === 0 && b.added === T0, 'a word here takes the file\'s text and lists, keeps its id: ' + JSON.stringify(b));
    ok(JSON.stringify(p.counts) === JSON.stringify({ add: 1, spelling: 1, meaning: 1, note: 1, clearMeaning: 0, clearNote: 0, lists: 1, leave: 1, remove: 0, example: 0, clearExample: 0 }) && !p.remove.length, 'counts ' + JSON.stringify(p.counts));
    const lists = Object.fromEntries(p.lists.map((l) => [l.tag, l.plus + '/' + l.minus]));
    ok(lists.A === '0/1' && lists.D === '2/0' && lists.E === '1/0' && !lists.B && !lists.C, 'list changes ' + JSON.stringify(lists));
    const a = p.update.find((c) => c.id === 'a'), c = p.update.find((x) => x.id === 'c');
    ok(a && a.order === 2 && a.en === 'to eat' && c && c.order === 3 && c.en === 'typed here' && c.tags.join('|') === 'C', 'unchanged words only move; a word not in the file keeps everything but its place');
    ok(p.notInFile === 1 && p.order === 2, 'one word not in the file; two only move');
    ok(here[1].vi === 'xin chào' && here[1].tags.join('|') === 'A|B', 'the cards passed in are not changed');
    // apply it, then sync the same file again: nothing to do
    const after = here.map((x) => p.update.find((u) => u.id === x.id) || x).concat(p.add.map((x, i) => ({ ...x, id: 'n' + i, added: T0 }))).sort((x, y) => x.order - y.order);
    const again = planSync(after, file);
    ok(!again.add.length && !again.update.length && again.notInFile === 1, 'a second sync changes nothing: ' + JSON.stringify(again.counts));
    // an empty file changes no words, only places
    const none = planSync(here, []);
    ok(!none.add.length && none.update.every((u) => u.en === here.find((x) => x.id === u.id).en) && none.notInFile === 3, 'an empty file changes nothing but order');
  });

  await test('sync: only words marked in the delete column are deleted, and Import never adds a marked word', () => {
    // reading the column: any mark but blank / no / 0 / false; the Vietnamese header names work too; no header, no marks
    const read = cardsFromCsv('vi,en,note,tags,delete\năn,,,,x\nnhà,house,,D,\nxin chào,,,,no\ncon mèo,cat,,,Yes\nđi,,,,0\n').cards;
    ok(read.map((c) => (c.del ? 1 : 0)).join('') === '10010', 'marks read: ' + JSON.stringify(read));
    ok(cardsFromCsv('Vietnamese,English,Xóa\năn,to eat,x\n').cards[0].del === true, 'the header Xóa names the delete column');
    ok(!cardsFromCsv('ăn,to eat,,A,x\n').cards[0].del, 'without a header row a fifth column means nothing');
    // only real marks delete: other text is reported (odd) and the word kept; an invisible character alone is blank
    const marks = cardsFromCsv('vi,delete\na,-\nb,keep\nc,\u200b\nd,✓\ne, X \n');
    ok(marks.cards.map((c) => (c.del ? 1 : 0)).join('') === '00011' && marks.odd.join('|') === '-|keep', 'marks: ' + JSON.stringify(marks));
    const card = (id, vi, en, tags, order) => ({ id, vi, en, note: '', tags, added: T0, order, source: 'test' });
    const here = [card('a', 'ăn', 'to eat', ['A'], 0), card('b', 'xin chào', 'hi', ['A', 'B'], 1), card('c', 'tự gõ', 'typed here', ['C'], 2), card('d', 'Ăn', 'eat (copy)', ['A'], 3)];
    const file = cardsFromCsv('vi,en,note,tags,delete\năn,,,,x\nnhà,house,,D,\ncon mèo,cat,,,x\nxin chào,hi,,A; B,\năn,to eat,,A,\n').cards;
    const p = planSync(here, file);
    ok(p.remove.map((c) => c.id).join('|') === 'a|d' && p.counts.remove === 2, 'a marked word goes, every copy, and the mark beats its unmarked row: ' + JSON.stringify(p.remove));
    ok(p.add.length === 1 && p.add[0].vi === 'nhà' && p.add[0].order === 0, 'a marked word not here is never added: ' + JSON.stringify(p.add));
    ok(!p.update.some((u) => u.id === 'a' || u.id === 'd') && !p.update.length, 'nothing else changes (the others keep their places): ' + JSON.stringify(p.update));
    ok(p.notInFile === 1 && Object.fromEntries(p.lists.map((l) => [l.tag, l.plus + '/' + l.minus])).A === '0/2', 'the word left out of the file stays; list A loses the two deleted words');
    ok(p.unmatched.join('|') === 'con mèo', 'a marked word that matched nothing is reported: ' + JSON.stringify(p.unmatched));
    const after = here.filter((x) => !p.remove.includes(x)).concat(p.add.map((x, i) => ({ ...x, id: 'n' + i, added: T0 })));
    const again = planSync(after, file);
    ok(!again.add.length && !again.update.length && !again.remove.length, 'syncing the same file again does nothing: ' + JSON.stringify(again.counts));
    const imp = planImport([card('b', 'xin chào', 'hi', ['A'], 0)], file);
    ok(imp.add.map((c) => c.vi).join('|') === 'nhà' && imp.dupes === 1 && imp.tagged[0].tags.join('|') === 'A|B' && imp.add.every((c) => !c.del), 'Import adds nhà only, skips every marked word: ' + JSON.stringify(imp));
  });

  await test('review 0.6.1: a missing column changes nothing, blanks are counted as clears, file text is made safe', () => {
    const card = (id, vi, en, note, tags, order) => ({ id, vi, en, note, tags, added: T0, order, source: 'test' });
    const here = [card('a', 'ăn', 'to eat', 'ăn cơm', ['A'], 0), card('b', 'nhà', 'house', '', ['B'], 1)];
    // a file with only vi and en (an export picked by mistake): notes and lists stay
    const two = cardsFromCsv('vi,en\năn,to eat\nnhà,home\n');
    ok(two.cols.join('|') === 'vi|en', 'columns found: ' + JSON.stringify(two.cols));
    const p = planSync(here, two.cards, two.cols);
    const a = p.update.find((u) => u.id === 'a'), b = p.update.find((u) => u.id === 'b');
    ok(!a && b && b.en === 'home' && b.note === '' && b.tags.join('|') === 'B' && p.counts.meaning === 1 && p.counts.lists === 0, 'only the meaning changes: ' + JSON.stringify(p.update));
    // a blank cell in a column the file has clears the field, counted apart from changes
    const blank = cardsFromCsv('vi,en,note,tags\năn,,,A\nnhà,house,,B\n');
    const q = planSync(here, blank.cards, blank.cols);
    ok(q.counts.clearMeaning === 1 && q.counts.clearNote === 1 && q.counts.meaning === 0 && q.counts.note === 0, 'clears counted: ' + JSON.stringify(q.counts));
    // direction marks, control and zero-width characters leave the Vietnamese, in a file and in a saved card
    const odd = cardsFromCsv('vi,en\n\u202eăn\u200b,to eat\n').cards[0];
    ok(odd.vi === 'ăn', 'file word cleaned: ' + JSON.stringify(odd.vi));
    ok(sanitizeCard({ id: 'abc-1', vi: 'n\u0007hà', added: T0 }).vi === 'n hà', 'a control character in a saved word becomes a space');
    ok(sanitizeCard({ id: 'abc-1', vi: 'n\u202ehà', added: T0 }).vi === 'nhà', 'a direction mark is dropped from a saved word');
    // a long meaning is cut as a saved card cuts it, so a second sync finds nothing to change
    const long = 'a'.repeat(499) + ' ' + 'b'.repeat(50);
    const lf = cardsFromCsv('vi,en\nnhà,' + long + '\n');
    const saved = sanitizeCard({ id: 'abc-1', vi: 'nhà', en: lf.cards[0].en, added: T0 });
    ok(saved.en === lf.cards[0].en, 'file text = saved text: ' + lf.cards[0].en.length + ' vs ' + saved.en.length);
    // more than 20,000 rows: the rest is not read, and that is reported
    const big = cardsFromCsv('vi\n' + Array.from({ length: 20001 }, (_, i) => 'w' + i).join('\n'));
    ok(big.cut === true && big.cards.length === 19999, 'cut reported: ' + big.cards.length);
    ok(cardsFromCsv('vi\nmột\n').cut === false, 'a short file is not cut');
  });

  await test('cloud: repository names and keys are checked, text survives base64, a backup never holds the key', async () => {
    ok(repoName('vn-cards/data') === 'vn-cards/data' && repoName(` ${['https:', '', 'github.com', 'a-b', 'c.d_e.git', ''].join('/')} `) === 'a-b/c.d_e', 'repository forms');
    ok(['', 'a', 'a/b/c', '-a/b', 'a/..', 'a/.', 'a b/c', 'a/b?x=1', '../x', 'a/b#c'].every((r) => repoName(r) === ''), 'bad repository names refused');
    const fine = 'github_pat_' + 'A1b2_'.repeat(16);
    ok(keyOf(' ' + fine + ' ') === fine, 'a fine-grained key');
    ok(keyOf('ghp_' + 'a'.repeat(36)) === '' && keyOf('github_pat_short') === '' && keyOf(fine + ' x') === '' && keyOf(fine + '\n') === fine, 'classic, short and padded keys refused');
    const text = 'vi,en\nxin chào,hello 🙂\nĐ,\n';
    ok(fromBase64(toBase64(text)) === text && fromBase64(toBase64(String.fromCharCode(0xfeff) + text)) === text, 'base64 round trip, byte-order mark dropped');
    const long = 'ă'.repeat(100000);
    ok(fromBase64(toBase64(long)) === long, 'long text survives base64');
    ok(await digest('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'SHA-256');
    // a backup keeps the settings and nothing else from kv: never the key, nor this device's notes
    const dump = { kv: [['settings', { newPerDay: 5 }], ['cloud', { repo: 'a/b', key: fine }], ['cloudState', { sha: 'x' }], ['lastBackup', { at: 1 }]], cards: [], states: [], log: [] };
    const b = makeBackup(dump);
    ok(!b.includes(fine) && !b.includes('cloudState') && !b.includes('lastBackup') && b.includes('newPerDay'), 'backup leaves the key out: ' + b);
    ok(readBackup(b).stores.kv.length === 1 && dump.kv.length === 4, 'restores the settings only; the dump passed in is unchanged');
    // which list updates wait for a tap
    const plan = (c) => ({ counts: { remove: 0, clearMeaning: 0, clearNote: 0, ...c } });
    const read = (r) => ({ odd: [], cut: false, ...r });
    ok(needsReview(plan({}), read({})) === '' && needsReview(plan({ remove: 1 }), read({})) === 'deletes'
      && needsReview(plan({ clearMeaning: 6, clearNote: 5 }), read({})) === 'clears' && needsReview(plan({ clearNote: 10 }), read({})) === ''
      && needsReview(plan({}), read({ odd: ['-'] })) === 'marks' && needsReview(plan({}), read({ cut: true })) === 'cut', 'review rules');
    ok(needsReview(plan({ meaning: 1 }), read({}), { first: true }) === 'first' && needsReview(plan({ leave: 1 }), read({}), { first: true }) === 'first'
      && needsReview(plan({ add: 30 }), read({}), { first: true }) === '', 'first sync after connecting: a change to a word here waits; new words don\u2019t');
    ok(needsReview(plan({ meaning: 20 }), read({}), { size: 100 }) === '' && needsReview(plan({ meaning: 21 }), read({}), { size: 100 }) === 'edits'
      && needsReview(plan({ meaning: 57 }), read({}), { size: 1129 }) === '' && needsReview(plan({ note: 58 }), read({}), { size: 1129 }) === 'edits'
      && needsReview(plan({ leave: 21 }), read({}), { size: 10 }) === 'lists' && needsReview(plan({ add: 500 }), read({})) === ''
      && needsReview(plan({ add: 501 }), read({})) === 'adds', 'big updates wait: over max(20, 5%) edits or list leavings, over 500 new words');
    // a saved file is recognised as this device's own, whatever its date; its summary is read safely
    const mine = { kv: [], cards: [{ id: 'c1', vi: 'ăn' }], states: [], log: [{ id: 'l1' }, { id: 'l2' }] };
    const saved = makeBackup(mine, Date.UTC(2026, 11, 15));
    ok(await markOf(saved) === await digest(makeBackup(mine, 0)) && await markOf('not json') === '' && await markOf('[1]') === '', 'mark of a saved file');
    const sum = progressSummary(saved);
    ok(sum.words === 1 && sum.answers === 2 && sum.at === Date.UTC(2026, 11, 15) && progressSummary('{').words === 0, 'summary: ' + JSON.stringify(sum));
  });

  await test('cloud: only what the list changed since it was last applied comes in; an edit or a delete here stays', async () => {
    const rows = (text) => cardsFromCsv(text).cards;
    const all = ['vi', 'en', 'note', 'tags'];
    const v1 = 'vi,en,note,tags\năn,to eat,,food\nuống,to drink,,food\nngủ,to sleep,,\n';
    const here = [ // since v1 was applied: ăn's meaning edited here, a list added to uống here, ngủ deleted here
      { id: 'a', vi: 'ăn', en: 'eat (mine)', note: '', tags: ['food'], order: 0 },
      { id: 'b', vi: 'uống', en: 'to drink', note: '', tags: ['food', 'mine'], order: 1 },
    ];
    const p0 = planSync(here, rows(v1), all, rows(v1));
    ok(!p0.add.length && !p0.update.length && p0.kept === 1, 'the list unchanged: nothing comes in, the edits and the delete stay: ' + JSON.stringify(p0.counts));
    const p1 = planSync(here, rows(v1));
    ok(p1.add.length === 1 && p1.counts.meaning === 1 && p1.counts.leave === 1, 'no base (a file picked by hand): the file wins, as before');
    const v2 = 'vi,en,note,tags\năn,to eat,a verb,food\nuống,to drink (water),,food\nngủ,to sleep (at night),,\n';
    const p2 = planSync(here, rows(v2), all, rows(v1));
    const a = p2.update.find((c) => c.id === 'a'), b = p2.update.find((c) => c.id === 'b');
    ok(a && a.en === 'eat (mine)' && a.note === 'a verb', 'ăn: the edit here stays, the new note comes in');
    ok(b && b.en === 'to drink (water)' && b.tags.join() === 'food,mine', 'uống: the new meaning comes in, the list added here stays');
    ok(p2.add.length === 1 && p2.add[0].vi === 'ngủ' && p2.kept === 0, 'ngủ: changed in the list, so it comes back');
    const v3 = 'vi,en,note,tags,delete\năn,to eat,,food,x\nuống,to drink,,food,\n';
    ok(planSync(here, rows(v3), [...all, 'del'], rows(v1)).counts.remove === 1, 'a delete mark still deletes');
  });

  await test('cloud: reads the list and writes progress through a stand-in GitHub, sending the key only there', async () => {
    const setup = { repo: 'o/r', key: 'github_pat_' + 'x'.repeat(40) };
    const base = `${API}/repos/o/r/contents/`;
    const seen = [];
    let fileSha = '', fileText = ''; // progress.json on the stand-in ('' = not there yet)
    let master = 'vi,en\năn,to eat\n', masterStatus = 200;
    const res = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    const fake = async (url, init) => {
      seen.push({ url, init });
      if (url === base + MASTER) return res(masterStatus, masterStatus === 200 ? master : { message: 'no' });
      if (url === base + PROGRESS) {
        if (init.method === 'GET' && !fileSha) return res(404, { message: 'Not Found' });
        if (init.method === 'GET') return init.headers.Accept.includes('raw') ? res(200, fileText) : res(200, { sha: fileSha, content: '' });
        const want = fileSha, put = JSON.parse(init.body), got = put.sha || '';
        if (got !== want) return res(want && !got ? 422 : 409, { message: 'sha' });
        fileSha = 'v' + seen.length;
        fileText = fromBase64(put.content);
        return res(want ? 200 : 201, { content: { sha: fileSha } });
      }
      return res(404, {});
    };
    ok(await readMaster(setup, fake) === master, 'reads the list');
    const r0 = seen[0].init;
    ok(seen[0].url === base + MASTER && r0.method === 'GET' && r0.headers.Authorization === 'Bearer ' + setup.key && r0.headers.Accept === 'application/vnd.github.raw+json', 'asks for the file itself, with the key');
    ok(r0.redirect === 'error' && r0.credentials === 'omit' && r0.cache === 'no-store' && r0.referrerPolicy === 'no-referrer', 'no redirects, cookies, caching or referrer');
    // the first write creates the file; a version this device hasn't seen is never written over
    ok(await readProgress(setup, fake) === null, 'no progress saved yet');
    const s1 = await writeProgress(setup, '{"a":1}', '', fake);
    ok(s1.sha && s1.sha === fileSha, 'created: ' + JSON.stringify(s1));
    const sent = JSON.parse(seen.at(-1).init.body);
    ok(fromBase64(sent.content) === '{"a":1}' && !('sha' in sent) && seen.at(-1).init.method === 'PUT', 'the progress, base64, no version');
    const c2 = await writeProgress(setup, '{"a":2}', 'stale', fake);
    ok(c2.clash === true && fileText === '{"a":1}', 'a stale version: refused, nothing written over');
    const c3 = await writeProgress(setup, '{"a":3}', '', fake);
    ok(c3.clash === true && fileText === '{"a":1}', 'a version never seen here: refused too');
    const s4 = await writeProgress(setup, '{"a":4}', fileSha, fake);
    ok(s4.sha === fileSha && s4.sha !== s1.sha && fileText === '{"a":4}', 'the version seen here: written');
    const got = await readProgress(setup, fake);
    ok(got && got.sha === fileSha && got.text === '{"a":4}', 'reads the saved progress and its version');
    ok(seen.some((x) => x.url === base + PROGRESS && x.init.method === 'GET' && x.init.headers.Accept === 'application/vnd.github.object+json'),
      'asks for the version in the form GitHub serves past 1 MB');
    ok(seen.every((x) => x.url.startsWith(base) && x.init.headers.Authorization === 'Bearer ' + setup.key), 'every request goes to the one repository, with the key');
    // refusals become words
    masterStatus = 401;
    let msg = '';
    try { await readMaster(setup, fake); } catch (e) { msg = e.message; }
    ok(/refused the access key/.test(msg), '401: ' + msg);
    masterStatus = 404; msg = '';
    try { await readMaster(setup, fake); } catch (e) { msg = e.message; }
    ok(msg.includes(MASTER), '404: ' + msg);
    ok(/Contents/.test(trouble(403, MASTER)), '403 says what the key needs');
    masterStatus = 200; master = 'a'.repeat(MAX_MASTER + 1); msg = '';
    try { await readMaster(setup, fake); } catch (e) { msg = e.message; }
    ok(/5 MB/.test(msg), 'a list over 5 MB is refused: ' + msg.slice(0, 80));
  });

  await test('release: the service worker caches this version, and every file it lists is served', async () => {
    const sw = await (await fetch('../sw.js', { cache: 'no-store' })).text();
    ok(sw.includes(`const VERSION = '${APP}-v${VERSION}'`), `sw.js VERSION must be '${APP}-v${VERSION}' (bump both)`);
    const files = [...sw.matchAll(/^\s+'([^']+)',$/gm)].map((m) => m[1]);
    ok(files.includes('js/app.js') && files.includes('vendor/ts-fsrs.js') && files.length >= 5, 'FILES list found');
    for (const f of files) {
      const res = await fetch('../' + f, { cache: 'no-store' });
      ok(res.ok, `${f}: ${res.status} (one missing file stops the whole offline install)`);
    }
  });
}

(async () => {
  await run();
  const s = document.getElementById('summary');
  s.textContent = `${results.pass} passed, ${results.fail} failed · ${APP} ${VERSION}`;
  s.className = results.fail ? 'fail' : 'pass';
  results.done = true;
})();
