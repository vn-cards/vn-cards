// app.js: screens and wiring. Routes: #sets (home: your sets), #set/<tag> (one set; no tag = all words),
// #flash/<tag> (Flashcards), #learn/<tag> (Learn rounds), #practice/<tag> (Practice again: rounds that never change the
// schedule), #progress (coming up, each day, words, trouble words), #drill (Practice these: Practice again on the trouble
// words), #today (the schedule: counts, start), #review (practice),
// #cards (search, list; import, export and Sync lists under Files), #card/<id> (add or edit one), #settings.
// All text is set with textContent (never innerHTML).

import { APP, VERSION } from './config.js';
import { h, view, setView, toast, stamp, shareOrDownload } from './ui.js';
import { db } from './db.js';
import {
  makeBackup, readBackup, sanitizeSettings, sanitizeCard, SETTING_DEFAULTS, KINDS, MAX_WORD, MAX_MEANING, MAX_TEXT, newId, wellFormed,
  cleanWord, MAX_THINK, MAX_EXAMPLE,
} from './io.js';
import { check, clean, plain, codeLabel, spellingChoices, findWord } from './viet.js';
import { AGAIN, HARD, GOOD, EASY, rate, preview, spanWords, buildSession, requeue, freshState, nextDue, slips, lists } from './srs.js';
import { cardsFromCsv, planImport, planSync, toCsv } from './csv.js';
import { MASTER, PROGRESS, repoName, keyOf, readMaster, readProgress, writeProgress, progressSummary, needsReview, digest, markOf } from './cloud.js';
import { SAMPLE, SAMPLE_TAG } from './sample.js';
import { watchVoices, currentVoice, say, setVoiceChoice, voicesOffered, voiceQuality } from './speak.js';
import { watchSwipe, SWIPE_MIN } from './swipe.js';
import {
  studySets, setCards, wordStatus, progress, learnRound, meaningChoices, flashStart, flashCard, flashDone, flashAnswer, flashUndo,
  flashKeepGoing, ROUND, practiceOrder, practiceItems, practiceNext, report, troubleWords, BACK, SLOW, SLOW_MIN, RECOVERED, newToday,
} from './study.js';

// Test mode (?test=1) only on this computer, never on the live site: no service worker (so the files on disk always
// run), a handle for scripted checks, and a button that makes every practised card due now.
const TEST = new URLSearchParams(location.search).has('test') && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const app = {
  settings: { ...SETTING_DEFAULTS },
  busy: false, // true while something must not be interrupted by an update's reload
  lastRoute: null,
  pending: null, // today's session, worked out when Today is drawn, so Start can say the first word inside the tap
  session: null, // the practice under way: mode 'review' (Today), 'learn' (a set) or 'practice' (Practice again on a set or the trouble words)
  away: 0, // how many times the app has been put away: a question shown before one of them gets no answer time
  pendingLearn: null, // a set's cards and states, worked out when the set is drawn, so Learn can start inside the tap
  pendingDrill: null, // the trouble words, worked out when Progress is drawn, so Practice these can start inside the tap
  flash: null, // the Flashcards pass under way: { tag, f (study.js), flipped }; kept while the app is open
  cardQuery: '',
  listMem: new Map(), // per page with a long list (Cards, a set): { shown, y }, kept while the app is open
  listOnScreen: null, // the memory of the long list on screen now
  listUl: null, // that list's element (only this one is kept: the memory holds no page)
  listWatch: null, // its IntersectionObserver
  here: null, // the list page on screen (Cards or a set), so a card opened from it returns there
  backTo: { hash: '#cards', name: 'Cards' }, // where saving or deleting a card goes back to
  cloudBusy: false, // a cloud sync is under way
  cloudDue: false, // a sync waits for practice to end
  cloudLast: 0, // when the last sync started
  cloudPending: null, // a list update waiting for a tap: { text }
  cloudTimer: null, // progress goes up when this fires (after answering pauses)
  cloudFetch: null, // tests only: a stand-in for fetch
};

async function loadSettings() { app.settings = sanitizeSettings(await db.getKv('settings', null)); applyTheme(); setVoiceChoice(app.settings.voice); }

// Light or dark: 'system' follows the phone (app.css, prefers-color-scheme); 'light' and 'dark' hold one, by
// data-theme on <html>. The two theme-color metas (the bar above the page) follow: index.html gives each its scheme.
const THEMES = { system: 'Same as the phone', light: 'Light', dark: 'Dark' };
const THEME_BG = { light: '#f4f4f2', dark: '#0b0b0b' }; // --bg in app.css
function applyTheme() {
  const t = Object.hasOwn(THEMES, app.settings.theme) ? app.settings.theme : 'system';
  if (t === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
  document.querySelectorAll('meta[name=theme-color][data-scheme]').forEach((m) => {
    m.setAttribute('content', THEME_BG[t === 'system' ? m.getAttribute('data-scheme') : t]);
  });
}
async function saveSettings() { await db.setKv('settings', app.settings); }

/** Cards, states and (unless withLog is false: pages that don't use it skip reading the whole answer history) the log. */
async function loadAll(withLog = true) {
  const [cards, states, log] = await Promise.all([db.all('cards'), db.all('states'), withLog ? db.all('log') : []]);
  return { cards, states, log };
}

const byOrder = (a, b) => a.order - b.order || a.added - b.added;
const maxOrder = (cards) => cards.reduce((m, c) => Math.max(m, c.order), 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const kindsOn = () => KINDS.filter((k) => app.settings[k]);
const setName = (tag) => tag || 'All words';
// wellFormed: a tag stored before 0.5.0 could hold half an emoji, which encodeURIComponent throws on
const setHash = (name, tag) => `#${name}` + (tag ? '/' + encodeURIComponent(wellFormed(tag)) : '');
const MAX_LISTS = 200; // sets and list choices shown at once (a crafted file could carry millions)

// ---------- routes ----------
const routes = {
  sets: renderSets, set: renderSet, flash: renderFlash, learn: renderLearn, practice: renderPractice, progress: renderProgress,
  drill: renderDrill, today: renderToday, review: renderReview, cards: renderCards, card: renderCard, settings: renderSettings,
};
const TAB_OF = { set: 'sets', flash: 'sets', learn: 'sets', practice: 'sets', progress: 'sets', drill: 'sets', review: 'today', card: 'cards' };
const SESSION_ROUTES = ['review', 'learn', 'practice', 'drill']; // the pages that keep app.session

// ---------- answer times: from a question to the first response (a tap, a check, a flip) ----------
// a page drawn while hidden (an update's reload while the app was put away) never counts: NaN equals nothing
const startClock = () => ({ at: performance.now(), away: document.visibilityState === 'hidden' ? NaN : app.away, ms: undefined });
/** Milliseconds since the clock started, or null if the app was put away meanwhile or it was longer than a break. */
function clockNow(c) {
  if (!c || c.away !== app.away) return null;
  const ms = Math.round(performance.now() - c.at);
  return ms >= 0 && ms <= MAX_THINK ? ms : null;
}
/** The first response stops the clock; later ones (reading the answer, typing it again) don't count. */
function stopClock(c) { if (c && c.ms === undefined) c.ms = clockNow(c); }
/** The answer time to save with an answer: { ms } or nothing. */
function timeOf(c) {
  const ms = !c ? null : c.ms === undefined ? clockNow(c) : c.ms;
  return ms === null ? {} : { ms };
}
const VIA_OF = { review: 'today', learn: 'learn', practice: 'practice' };

function markTab(name) {
  const tab = TAB_OF[name] || name;
  document.querySelectorAll('#tabs a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

/** After a page is drawn: a new page starts at the top (a long list where you left it); focus its main field if it has one, else the page. */
function settle() {
  if (location.hash !== app.lastRoute) {
    const m = app.listOnScreen;
    view().scrollTop = m && app.listUl.isConnected ? m.y : 0; // a long list comes back where you left it
  }
  app.lastRoute = location.hash;
  const want = view().querySelector('[data-autofocus]:not([hidden])');
  (want || view()).focus({ preventScroll: true });
}

async function route() {
  const [name, arg] = (location.hash.slice(1) || 'sets').split('/');
  const key = Object.hasOwn(routes, name) ? name : 'sets';
  if (!SESSION_ROUTES.includes(key)) app.session = null; // leaving practice ends it; Today works out what's left
  const m = app.listOnScreen;
  if (m && app.listUl.isConnected) m.y = view().scrollTop; // where you were, even if no scroll event has come yet
  if (key === 'card' && app.here) app.backTo = app.here; // a card opened from Cards or a set goes back there
  app.here = null;
  markTab(key);
  try {
    await routes[key](arg ? decodeURIComponent(arg) : undefined);
  } catch (e) {
    setView(h('h1', { text: 'Something went wrong' }), h('p', { class: 'muted', text: String((e && e.message) || e) }));
  }
  settle();
  if (app.cloudDue && !PRACTICE.includes(key)) cloudSync(true);
}

// ---------- long lists: drawn a page at a time as you scroll ----------
const PAGE = 100;

/**
 * A list that draws PAGE rows, then the next PAGE each time you scroll near its end, so a deck of thousands opens as
 * fast as a small one: only what you reach is drawn. `key` names the page; its memory lasts while the app is open, so
 * coming back (say, after editing a card) draws as far as you'd got and settle() puts you back where you were.
 * Returns { els: the list, its note and an end marker; show(items, fresh) }. fresh = a new search: start from PAGE.
 */
function growingList(key, cls, row, noteFor) {
  const mem = app.listMem.get(key) || { shown: PAGE, y: 0 };
  app.listMem.set(key, mem);
  const ul = h('ul', { class: 'list ' + cls });
  const note = h('p', { class: 'hint' });
  const end = h('div', { class: 'list-end' });
  app.listUl = ul;
  app.listOnScreen = mem;
  let items = [], n = 0;
  const grow = (upTo) => {
    const next = items.slice(n, upTo);
    if (next.length) ul.append(...next.map(row));
    n += next.length;
    mem.shown = Math.max(PAGE, n);
    note.textContent = noteFor(n, items.length);
  };
  if (app.listWatch) app.listWatch.disconnect();
  const watch = new IntersectionObserver((seen) => {
    if (!seen.some((e) => e.isIntersecting) || n >= items.length) return;
    grow(n + PAGE);
    look(); // the end may still be in reach
  }, { root: view(), rootMargin: '0px 0px 600px 0px' });
  const look = () => { watch.unobserve(end); watch.observe(end); }; // observing afresh reports where the end is now
  app.listWatch = watch;
  watch.observe(end);
  return {
    els: [ul, note, end],
    show(list, fresh) {
      items = list; n = 0;
      ul.replaceChildren();
      grow(fresh ? PAGE : mem.shown);
      look();
    },
  };
}

const shownOf = (n, total) => (n < total ? `Showing ${n} of ${total}. More load as you scroll.` : '');

// ---------- Sets (home) ----------
const STATUS_WORDS = { new: 'not started', learning: 'learning', mastered: 'mastered' };
const countsWords = (p) => `${p.mastered} mastered · ${p.learning} learning · ${p.new} not started`;
const stat = (n, label) => h('div', { class: 'stat' }, h('b', { text: String(n) }), h('span', { text: label }));

/** A bar in three parts: mastered, learning, not started. Sizes go through the CSSOM (no inline style attribute). */
function progressBar(p) {
  const parts = [['b-mastered', p.mastered], ['b-learning', p.learning], ['b-new', p.new]].map(([cls, n]) => {
    const s = h('span', { class: cls, hidden: n === 0 });
    s.style.flexGrow = String(n);
    return s;
  });
  return h('div', { class: 'bar', role: 'img', 'aria-label': countsWords(p) }, parts);
}

/** With no cards at all (Sets and Today). */
function noCardsYet() {
  return h('div', { class: 'card' },
    h('h2', { text: 'No cards yet' }),
    h('p', { text: 'Add your own words on the Cards tab, one at a time or from a spreadsheet file, or start with 30 common words.' }),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'primary', onclick: (e) => loadSample(e.currentTarget) }, 'Load 30 sample words'),
      h('a', { class: 'btn', href: '#cards' }, 'Go to Cards')));
}

async function renderSets() {
  const now = Date.now();
  const data = await loadAll(false);
  const top = h('div', { class: 'top' }, h('h1', { text: 'Sets' }), h('span', { text: `${APP} ${VERSION}` }));
  if (!data.cards.length) { setView(top, noCardsYet()); return; }
  const s = buildSession({ ...data, settings: app.settings, now });
  app.pending = s; // Start here begins Today's practice, inside the tap
  const today = h('div', { class: 'card row between today-line' },
    h('div', { class: 'grow' },
      h('b', { text: 'Today' }),
      h('p', { class: 'muted', text: s.items.length ? `${s.due} due · ${s.newCards} new` : 'All done for now.' })),
    s.items.length ? h('button', { type: 'button', class: 'primary', onclick: startSession }, `Start · ${s.items.length}`)
      : h('a', { class: 'btn', href: '#today' }, 'Open'));
  const sets = studySets(data.cards, data.states, app.settings);
  const list = h('ul', { class: 'list sets' }, sets.slice(0, MAX_LISTS).map((st) => h('li', {},
    h('a', { class: 'grow setlink', href: setHash('set', st.tag) },
      h('div', { class: 'row between' }, h('p', { class: 'w', text: setName(st.tag) }), h('small', { text: plural(st.words, 'word') })),
      progressBar(st),
      h('small', { text: countsWords(st) })))));
  const waiting = app.cloudPending ? h('div', { class: 'card row between' },
    h('p', { class: 'grow', text: 'Your list has an update that waits for you to look at it first.' }),
    h('button', { type: 'button', class: 'primary', onclick: reviewCloud }, 'Review')) : null;
  const clash = (await cloudState()).clash ? h('div', { class: 'card row between' },
    h('p', { class: 'grow', text: 'The progress saved in your repository is from another device or an earlier install: choose which to keep.' }),
    h('a', { class: 'btn primary', href: '#settings' }, 'Choose')) : null;
  const toProgress = h('a', { class: 'card row between progress-link', href: '#progress' },
    h('div', { class: 'grow' }, h('b', { text: 'Progress' }), h('p', { class: 'muted', text: 'Coming up, each day, trouble words' })),
    h('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }));
  setView(top, clash, waiting, today, toProgress, list,
    sets.length > MAX_LISTS ? h('p', { class: 'hint', text: `Showing ${MAX_LISTS} of ${sets.length} sets.` }) : null,
    h('p', { class: 'hint', text: 'A set is a list: a tag on your cards. Add words or import a list on the Cards tab.' }));
}

/** A set with no words: its cards were deleted or re-tagged, or the link was made up. */
function noSuchSet(tag) {
  setView(h('a', { class: 'back', href: '#sets' }, '‹ Sets'), h('h1', { text: setName(tag) }),
    h('p', { class: 'muted', text: 'No words in this set. A set is a tag on your cards: add it to a card, or import a list, on the Cards tab.' }));
}

/** One set: its progress, Flashcards and Learn, and its words. tag '' = all words. */
async function renderSet(tag = '') {
  const data = await loadAll(false);
  const cards = setCards(data.cards, tag);
  const stateById = new Map(data.states.map((s) => [s.id, s]));
  if (!cards.length) { noSuchSet(tag); return; }
  const back = h('a', { class: 'back', href: '#sets' }, '‹ Sets');
  app.pendingLearn = { tag, cards, all: data.cards, stateById };
  const kinds = kindsOn();
  const p = progress(cards, stateById, kinds);
  const round = learnRound(cards, stateById, app.settings);
  const started = p.words - p.new; // words Practice again can go over

  const front = h('select', { id: 'f-front' },
    h('option', { value: 'vi', selected: app.settings.flashFront === 'vi' }, 'Vietnamese'),
    h('option', { value: 'en', selected: app.settings.flashFront === 'en' }, 'English'));
  front.addEventListener('change', async () => { app.settings.flashFront = front.value; app.settings = sanitizeSettings(app.settings); await saveSettings(); });
  const shuffle = h('input', { type: 'checkbox', id: 'f-shuffle', checked: app.settings.flashShuffle });
  shuffle.addEventListener('change', async () => { app.settings.flashShuffle = shuffle.checked; app.settings = sanitizeSettings(app.settings); await saveSettings(); });
  const fl = app.flash;
  const inSet = new Set(cards.map((c) => c.id));
  // a paused pass carries on only if every card in it is still in the set (a deleted word would be sorted and logged)
  const resume = fl && fl.tag === tag && fl.f.i > 0 && !flashDone(fl.f) && fl.f.order.every((c) => inSet.has(c.id));

  const words = growingList('set/' + tag, 'cards', (c) => {
    const st = wordStatus(c, stateById, kinds);
    return h('li', {},
      h('a', { class: 'grow cardlink', href: '#card/' + encodeURIComponent(c.id) },
        h('p', { class: 'w', lang: 'vi', text: c.vi }),
        c.en ? h('small', { text: c.en }) : null),
      h('small', { class: 'pill st-' + st, text: STATUS_WORDS[st] }));
  }, shownOf);
  words.show(cards, false);
  app.here = { hash: location.hash, name: setName(tag) };

  // the two modes up top, like big buttons; their options and what each one does below
  const tile = (title, sub, onclick, disabled) => h('button', { type: 'button', class: 'tile', onclick, disabled },
    h('b', { text: title }), h('small', { text: sub }));
  setView(
    back,
    h('div', { class: 'top' }, h('h1', { text: setName(tag) }), h('span', { text: plural(cards.length, 'word') })),
    progressBar(p),
    h('p', { class: 'muted counts', text: countsWords(p) }),
    h('div', { class: 'tiles' },
      tile('Flashcards', resume ? `Carry on · ${fl.f.i + 1} of ${fl.f.order.length}` : 'Flip and sort', () => startFlash(tag, resume)),
      round.items.length ? tile('Learn', `${round.left} to go`, startLearn)
        : started ? tile('Practice again', `✓ All mastered · ${plural(started, 'word')}`, () => startPractice(app.pendingLearn))
          : tile('Learn', '✓ All mastered', null, true)),
    h('div', { class: 'card modes' },
      h('label', { class: 'check between', for: 'f-front' }, 'Flashcards show first', front),
      h('label', { class: 'check', for: 'f-shuffle' }, shuffle, 'Shuffle flashcards'),
      resume ? h('button', { type: 'button', class: 'linkbtn', onclick: () => startFlash(tag, false) }, 'Start flashcards over') : null,
      round.items.length && started ? h('button', { type: 'button', class: 'linkbtn', onclick: () => startPractice(app.pendingLearn) },
        `Practice again: the ${plural(started, 'word')} you’ve started`) : null,
      h('p', { class: 'hint', text: 'Flashcards: flip each card, then sort it into Know or Still learning. They never change your schedule.' }),
      h('p', { class: 'hint', text: `Learn: rounds of ${ROUND} words. Pick the answer first, then type it; two right in a row each way masters a word. Learn saves your answers, so mastered words come back in Today when they’re due.` }),
      h('p', { class: 'hint', text: 'Practice again: the same rounds over words you’ve started, weakest first, as often as you like. It never changes your schedule.' })),
    h('h2', { class: 'section', text: 'Words' }),
    words.els,
  );
}

// ---------- Flashcards: flip, then sort into Know or Still learning. Nothing here touches the schedule. ----------
function startFlash(tag, carryOn) {
  const pl = app.pendingLearn;
  if (!pl || pl.tag !== tag) return;
  if (!carryOn || !app.flash || app.flash.tag !== tag) app.flash = { tag, cards: pl.cards, f: flashStart(pl.cards, app.settings.flashShuffle), flipped: false };
  history.pushState(null, '', setHash('flash', tag));
  markTab('flash');
  drawFlash(true); // inside the tap, so the first word can be said aloud
  settle();
}

async function renderFlash(tag = '') {
  if (!app.flash || app.flash.tag !== tag) {
    const cards = setCards(await db.all('cards'), tag);
    app.flash = { tag, cards, f: flashStart(cards, app.settings.flashShuffle), flipped: false };
  }
  drawFlash(false);
}

function drawFlash(sayIt) {
  const fl = app.flash;
  if (!fl.f.order.length) {
    setView(h('div', { class: 'top' }, h('h1', { text: 'Flashcards' })), h('p', { class: 'muted', text: 'No words in this set.' }),
      h('a', { class: 'btn', href: '#sets' }, 'Back to Sets'));
    return;
  }
  if (flashDone(fl.f)) { drawFlashDone(); return; }
  const ui = fl.ui = {
    count: h('span', {}),
    piles: h('p', { class: 'hint piles' }),
    stamp: h('div', { class: 'stamp', 'aria-hidden': 'true' }),
    face: h('div', { class: 'face', 'aria-live': 'polite' }),
    tip: h('p', { class: 'hint tip' }),
    undo: h('button', { type: 'button', class: 'linkbtn', hidden: true, onclick: () => flashBack() }, '↶ Undo'),
  };
  ui.card = h('div', { class: 'card review flash swipeable' }, ui.stamp, ui.face, ui.tip);
  watchFlashSwipes(ui.card);
  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Flashcards' }), ui.count),
    ui.card,
    h('div', { class: 'answers two' },
      h('button', { type: 'button', class: 'still', onclick: () => flashSort(false) }, '✗ Still learning'),
      h('button', { type: 'button', class: 'know', onclick: () => flashSort(true) }, '✓ Know')),
    ui.piles,
    h('div', { class: 'foot' }, h('p', { class: 'hint' }, h('a', { href: setHash('set', fl.tag), text: 'Back to ' + setName(fl.tag) })), ui.undo),
  );
  showFlash(sayIt);
}

function showFlash(sayIt) {
  const fl = app.flash, f = fl.f, ui = fl.ui;
  fl.flipped = false;
  fl.clock = startClock();
  ui.count.textContent = `${f.i + 1} / ${f.order.length}`;
  ui.piles.textContent = `Know ${f.know.length} · Still learning ${f.still.length}`;
  ui.undo.hidden = !f.last;
  drawFace();
  if (sayIt && app.settings.flashFront === 'vi' && app.settings.sayPrompt) say(flashCard(f).vi);
}

/** The card's front, and after a flip its back under it. */
function drawFace() {
  const fl = app.flash, ui = fl.ui, c = flashCard(fl.f);
  const viSide = () => [h('p', { class: 'vi', lang: 'vi', text: c.vi }), h('div', { class: 'row' }, hearBtn(c.vi))];
  const enSide = () => [h('p', { class: 'en', text: c.en || '(no meaning on this card)' })];
  const frontVi = app.settings.flashFront !== 'en';
  const back = fl.flipped ? [h('hr'), ...(frontVi ? enSide() : viSide()), c.note ? h('p', { class: 'muted', lang: 'vi', text: c.note }) : null, exampleBlock(c)] : [];
  ui.face.replaceChildren(...present(...(frontVi ? viSide() : enSide()), ...back));
  ui.tip.textContent = fl.flipped ? (COARSE() ? 'Swipe right: Know · swipe left: Still learning.' : 'Keys: → Know · ← Still learning.')
    : (COARSE() ? 'Tap the card to flip it.' : 'Space flips the card.');
}

function flipFlash() {
  const fl = app.flash;
  if (!fl || !fl.ui || flashDone(fl.f)) return;
  fl.flipped = !fl.flipped;
  stopClock(fl.clock); // the time to recall: until the first flip
  drawFace();
  if (fl.flipped && app.settings.flashFront === 'en' && app.settings.sayAnswer) say(flashCard(fl.f).vi);
}

/**
 * knew = true: Know; false: Still learning. The next card shows inside the tap or swipe. The sort goes in the answer
 * log (Know as Good, Still learning as Again, via 'flash'), never in the schedule.
 */
function flashSort(knew) {
  const fl = app.flash;
  if (!fl || flashDone(fl.f)) return;
  const c = flashCard(fl.f), now = Date.now();
  const entry = { id: newId(now), key: `${c.id}:mean`, at: now, rating: knew ? GOOD : AGAIN, mistakes: [], answer: '',
    via: 'flash', how: 'sort', front: app.settings.flashFront === 'en' ? 'en' : 'vi', ...timeOf(fl.clock) };
  fl.lastLog = entry.id;
  fl.f = flashAnswer(fl.f, knew);
  save([{ store: 'log', put: entry }], 'Couldn’t save that card: ');
  if (flashDone(fl.f)) drawFlashDone(); else showFlash(true);
}

function flashBack() {
  const fl = app.flash;
  if (!fl || !fl.f.last) return;
  if (fl.lastLog) { save([{ store: 'log', del: fl.lastLog }], 'Couldn’t undo: '); fl.lastLog = null; }
  fl.f = flashUndo(fl.f);
  if (fl.ui && fl.ui.card.isConnected) showFlash(true);
  else { drawFlash(true); settle(); } // from the end-of-pass screen
}

function watchFlashSwipes(card) {
  const live = () => !!(app.flash && app.flash.ui && app.flash.ui.card === card && !flashDone(app.flash.f));
  watchSwipe(card, {
    enabled: live,
    onTap: () => { if (live()) flipFlash(); },
    onDrag: (dx) => { if (live()) dragLook(card, dx, 'Know', 'Still learning'); },
    onCancel: () => settleCard(card),
    onSwipe: (dir) => {
      if (!live()) { settleCard(card); return; }
      flyOff(card, dir === 'right' ? 1 : -1);
      flashSort(dir === 'right');
    },
  });
}

function drawFlashDone() {
  const fl = app.flash, f = fl.f;
  const restart = () => { fl.f = flashStart(fl.cards, app.settings.flashShuffle); drawFlash(true); settle(); };
  const keepGoing = () => { fl.f = flashKeepGoing(fl.f); drawFlash(true); settle(); };
  setView(
    h('div', { class: 'top' }, h('h1', { text: f.still.length ? 'End of the pile' : 'You know them all' }), h('span', { text: setName(fl.tag) })),
    h('div', { class: 'card' },
      h('div', { class: 'stats two' }, stat(f.know.length, 'know'), stat(f.still.length, 'still learning')),
      h('div', { class: 'row' },
        f.still.length ? h('button', { type: 'button', class: 'primary', onclick: keepGoing }, `Keep going · ${f.still.length}`) : null,
        h('button', { type: 'button', class: f.still.length ? null : 'primary', onclick: restart }, 'Start over'),
        f.last ? h('button', { type: 'button', onclick: () => flashBack() }, '↶ Undo') : null),
      h('p', { class: 'hint', text: 'Flashcards don’t change your schedule. To make words stick, Learn this set.' }),
      h('a', { class: 'btn', href: setHash('set', fl.tag) }, 'Back to ' + setName(fl.tag))),
  );
}

/** Keys for Flashcards: Space or Enter flips, → Know, ← Still learning, Ctrl+Z or ⌘Z takes back the last sort. */
function flashKey(e) {
  const fl = app.flash;
  if (!fl || !fl.ui || e.isComposing || e.keyCode === 229 || e.altKey) return;
  const at = e.target instanceof Element ? e.target : null;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    if (fl.f.last) { e.preventDefault(); flashBack(); }
    return;
  }
  if (e.ctrlKey || e.metaKey || (at && at.closest('input, textarea, select, button, a')) || flashDone(fl.f)) return;
  if (e.repeat) return; // a held arrow sorts one card, not the whole pile
  if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flipFlash(); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); flashSort(true); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); flashSort(false); }
}

// ---------- Learn: rounds on one set; answers are scheduled like any other ----------
function learnSession(tag, cards, all, stateById, round) {
  const lr = learnRound(cards, stateById, app.settings);
  const withMeaning = cards.filter((c) => c.en.trim()).length;
  // "pick the meaning" mixes in other meanings from the set, or from every card when the set is too small
  return { ...newSession({ items: lr.items }), mode: 'learn', tag, cards, all, stateById, round, pool: withMeaning >= 4 ? cards : all };
}

/** From the set's Learn button: draw the first question inside the tap, so it can be said aloud. */
function startLearn() {
  const pl = app.pendingLearn;
  if (!pl) return;
  app.session = learnSession(pl.tag, pl.cards, pl.all, new Map(pl.stateById), 1);
  history.pushState(null, '', setHash('learn', pl.tag));
  markTab('learn');
  sayPrompt(app.session.items[0]);
  drawReview();
  settle();
}

async function renderLearn(tag = '') {
  const r = app.session;
  if (!r || r.mode !== 'learn' || r.tag !== tag) {
    const data = await loadAll(false);
    const cards = setCards(data.cards, tag);
    if (!cards.length) { app.session = null; noSuchSet(tag); return; } // not "Set mastered"
    app.session = learnSession(tag, cards, data.cards, new Map(data.states.map((s) => [s.id, s])), 1);
  }
  drawReview();
}

/**
 * The end of a Learn round (v0.10.0): straight on to the next round, with the round's score in a toast, so a long run
 * isn't stopped every 7 words. The round screen still shows when the set is mastered or nothing is left to ask. Undo
 * reaches back only within a round.
 */
function roundEnd() {
  const r = app.session;
  const p = progress(r.cards, r.stateById, kindsOn());
  if (p.mastered === p.words || !r.answered || !learnRound(r.cards, r.stateById, app.settings).items.length) { drawRoundDone(); return; }
  toast(`Round ${r.round}: ${r.right} of ${r.seen.size} right the first time.`, 2500);
  nextRound();
}

function nextRound() {
  const r = app.session;
  if (!r || r.mode !== 'learn') return;
  app.session = learnSession(r.tag, r.cards, r.all, r.stateById, r.round + 1);
  sayPrompt(app.session.items[0]);
  drawReview();
  settle();
}

function drawRoundDone() {
  const r = app.session;
  const p = progress(r.cards, r.stateById, kindsOn());
  const all = p.mastered === p.words;
  setView(
    h('div', { class: 'top' }, h('h1', { text: all ? 'Set mastered' : `Round ${r.round} done` }), h('span', { text: setName(r.tag) })),
    h('div', { class: 'card' },
      progressBar(p),
      h('p', { class: 'muted', text: countsWords(p) }),
      r.answered ? h('p', { text: `This round: ${plural(r.answered, 'answer')} · ${r.right} of ${r.seen.size} right the first time.` }) : null,
      all ? h('p', { text: 'Every word in this set is mastered. They come back in Today when they’re due; Practice again and Flashcards work any time.' }) : null,
      h('div', { class: 'row' },
        all ? h('button', { type: 'button', class: 'primary', onclick: () => startPractice(r) }, 'Practice again')
          : h('button', { type: 'button', class: 'primary', onclick: nextRound }, 'Next round'),
        h('a', { class: 'btn', href: setHash('set', r.tag) }, 'Back to set'),
        r.undo ? h('button', { type: 'button', onclick: () => undo() }, '↶ Undo last answer') : null)),
  );
}

// ---------- Practice again: Learn's rounds over words already started, weakest first; never changes the schedule ----------
/**
 * queue: the words still to go, weakest first; done: words already got right in earlier rounds; total: the words at the
 * start. src is a set ({ tag, cards, all, stateById }) or the trouble words, which also bring their name, their page
 * (hash) and the page to go back to (home, homeName, backText).
 */
function practiceSession(src, stateById, queue, round, done, total) {
  const words = queue.slice(0, ROUND);
  const withMeaning = src.cards.filter((c) => c.en.trim()).length;
  return {
    ...newSession({ items: practiceItems(words, stateById, app.settings) }), mode: 'practice', tag: src.tag, cards: src.cards,
    all: src.all, stateById, round, pool: withMeaning >= 4 ? src.cards : src.all, queue, words, missed: [], done, total,
    name: src.name || setName(src.tag), hash: src.hash || setHash('practice', src.tag),
    home: src.home || setHash('set', src.tag), homeName: src.homeName || setName(src.tag), backText: src.backText || 'Back to set',
  };
}

/** From a set (its tile, or the end of Learn): src = { tag, cards, all, stateById }. Draws the first question inside the tap. */
function startPractice(src) {
  if (!src) return;
  const stateById = new Map(src.stateById);
  const queue = practiceOrder(src.cards, stateById, app.settings);
  if (!queue.length) return;
  app.session = practiceSession(src, stateById, queue, 1, 0, queue.length);
  if (/^#(practice|drill)(\/|$)/.test(location.hash)) history.replaceState(null, '', app.session.hash);
  else history.pushState(null, '', app.session.hash);
  markTab('practice');
  sayPrompt(app.session.items[0]);
  drawReview();
  settle();
}

async function renderPractice(tag = '') {
  const r = app.session;
  if (!r || r.mode !== 'practice' || r.hash !== setHash('practice', tag)) {
    const data = await loadAll(false);
    const cards = setCards(data.cards, tag);
    if (!cards.length) { app.session = null; noSuchSet(tag); return; }
    const stateById = new Map(data.states.map((s) => [s.id, s]));
    const queue = practiceOrder(cards, stateById, app.settings);
    if (!queue.length) { app.session = null; history.replaceState(null, '', setHash('set', tag)); await renderSet(tag); return; }
    app.session = practiceSession({ tag, cards, all: data.cards }, stateById, queue, 1, 0, queue.length);
  }
  drawReview();
}

/** What this round leaves: { right (words with no miss), missed, left (words still to go after it) }. */
function practiceTally(r) {
  const missed = r.words.filter((c) => r.missed.includes(c.id)).length;
  return { right: r.words.length - missed, missed, left: r.queue.length - r.words.length + missed };
}

function nextPracticeRound() {
  const r = app.session;
  if (!r || r.mode !== 'practice') return;
  const queue = practiceNext(r.queue, r.words.length, r.missed);
  if (!queue.length) return;
  app.session = practiceSession(r, r.stateById, queue, r.round + 1, r.done + practiceTally(r).right, r.total);
  sayPrompt(app.session.items[0]);
  drawReview();
  settle();
}

function drawPracticeDone() {
  const r = app.session, t = practiceTally(r), done = r.done + t.right;
  setView(
    h('div', { class: 'top' }, h('h1', { text: t.left ? `Practice round ${r.round} done` : 'All practised' }), h('span', { text: r.name })),
    h('div', { class: 'card' },
      h('p', { text: `${done} of ${plural(r.total, 'word')} practised` + (t.missed ? ` · ${t.missed} missed, back first next round.` : '.') }),
      r.answered ? h('p', { class: 'muted', text: `This round: ${plural(r.answered, 'answer')} · ${r.right} of ${r.seen.size} right the first time.` }) : null,
      h('p', { class: 'hint', text: 'Practice never changes your schedule: Today still brings each word back when it’s due.' }),
      h('div', { class: 'row' },
        t.left ? h('button', { type: 'button', class: 'primary', onclick: nextPracticeRound }, 'Next round')
          : h('button', { type: 'button', class: 'primary', onclick: () => startPractice(r) }, 'Practice again'),
        h('a', { class: 'btn', href: r.home }, r.backText),
        r.undo ? h('button', { type: 'button', onclick: () => undo() }, '↶ Undo last answer') : null)),
  );
}

// ---------- Progress: coming up, each day, words, trouble words (worked out here, from this device's data) ----------
const shortDay = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const dayName = (t, i) => (i === 0 ? 'Today' : i === 1 ? 'Tmrw' : new Date(t).toLocaleDateString(undefined, { weekday: 'short' }));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/**
 * A column chart: cols = [{ parts: [[class, n], …] (bottom first), top (a label above it, optional) }]; axis = a label
 * under each column, or [first, last]. Heights go through the CSSOM (no inline style attribute); the tallest column
 * fills 85% of the chart, leaving room for its label. The chart reads as one picture, described by `label`.
 */
function columnChart(cols, label, axis) {
  const max = Math.max(1, ...cols.map((c) => sum(c.parts.map(([, n]) => n))));
  const col = (c) => h('div', { class: 'col' },
    c.top ? h('small', { class: 'v', text: c.top }) : null,
    [...c.parts].reverse().map(([cls, n]) => {
      const s = h('span', { class: cls, hidden: n === 0 });
      s.style.height = `${(n / max) * 85}%`;
      return s;
    }));
  return h('div', { class: 'chart', role: 'img', 'aria-label': label },
    h('div', { class: 'cols' + (cols.length > THIN_OVER ? ' thin' : '') }, cols.map(col)),
    h('div', { class: 'axis' + (axis.length === cols.length ? ' each' : '') }, axis.map((t) => h('span', { text: t }))));
}
const THIN_OVER = 10; // more columns than this are drawn thin
const legend = (...keys) => h('p', { class: 'legend' }, keys.map(([cls, text]) => h('span', {}, h('i', { class: 'key ' + cls }), text)));

/** A trouble list: each word opens its card; note(e) says why it's here. */
const troubleList = (rows, note) => h('ul', { class: 'list cards trouble' }, rows.map((e) => h('li', {},
  h('a', { class: 'grow cardlink', href: '#card/' + encodeURIComponent(e.card.id) },
    h('p', { class: 'w', lang: 'vi', text: e.card.vi }), e.card.en ? h('small', { text: e.card.en }) : null),
  h('small', { class: 'pill', text: note(e) }))));

/** Practice these: Practice again over the trouble words, coming back to Progress. */
const drillSource = (data, words) => ({
  tag: '', cards: words, all: data.cards, stateById: new Map(data.states.map((s) => [s.id, s])),
  name: 'Trouble words', hash: '#drill', home: '#progress', homeName: 'Progress', backText: 'Back to Progress',
});

async function renderProgress() {
  const now = Date.now();
  const data = await loadAll();
  const back = h('a', { class: 'back', href: '#sets' }, '‹ Sets');
  if (!data.cards.length) { setView(back, h('h1', { text: 'Progress' }), noCardsYet()); return; }
  const rep = report({ ...data, settings: app.settings, now });
  const words = troubleWords(rep);
  app.pendingDrill = words.length ? drillSource(data, words) : null;
  app.here = { hash: '#progress', name: 'Progress' }; // a word opened from a trouble list comes back here

  const c = rep.coming, d = rep.days, last = d[d.length - 1];
  const done = c[0].done, left = c[0].due;
  const coming = columnChart(
    c.map((x, i) => ({ parts: i === 0 ? [['c-done', done], ['c-due', left]] : [['c-due', x.due]], top: x.due ? String(x.due) : i === 0 && done ? '✓' : '' })),
    `Reviews due each day: ${c.map((x, i) => `${dayName(x.day, i)} ${x.due}`).join(', ')}. Done today: ${done}.`,
    c.map((x, i) => dayName(x.day, i)));
  const answers = d.map((x) => x.right + x.missed);
  const each = columnChart(d.map((x) => ({ parts: [['c-right', x.right], ['c-missed', x.missed]] })),
    `Answers each day for the last ${BACK} days: ${sum(answers)} in all, ${sum(d.map((x) => x.missed))} missed.`,
    [shortDay(d[0].day), 'Today']);
  const weekAgo = d[d.length - 8];
  const known = columnChart(d.map((x) => ({ parts: [['c-mastered', x.mastered], ['c-learning', x.learning]] })),
    `Words known at the end of each day for the last ${BACK} days: today ${last.mastered} mastered and ${last.learning} learning; a week ago ${weekAgo.mastered} mastered and ${weekAgo.learning} learning.`,
    [shortDay(d[0].day), 'Today']);
  const pct = rep.week.answers ? `${Math.round((100 * rep.week.right) / rep.week.answers)}%` : '–';

  setView(
    back,
    h('div', { class: 'top' }, h('h1', { text: 'Progress' }), h('span', { text: rep.streak ? `${plural(rep.streak, 'day')} in a row` : '' })),
    h('div', { class: 'card' },
      h('h2', { text: 'Coming up' }),
      coming,
      legend(['c-done', 'done today'], ['c-due', 'due']),
      h('p', { text: `Today: ${done} done · ${left} left. Tomorrow: ${c[1].due}.` }),
      h('p', { class: 'hint', text: `Reviews due each day, as scheduled now. ${kindsOn().length > 1 ? 'A word practised both ways counts twice. ' : ''}New words you start in Learn or Today add to the days ahead.` })),
    h('div', { class: 'card' },
      h('h2', { text: 'Each day' }),
      h('div', { class: 'stats' }, stat(last.right + last.missed, 'answers today'), stat(pct, 'right, last 7 days'), stat(rep.streak, rep.streak === 1 ? 'day in a row' : 'days in a row')),
      each,
      legend(['c-right', 'right'], ['c-missed', 'missed']),
      h('p', { class: 'hint', text: `Every answer counts here: Today, Learn, Practice again and Flashcards (Still learning counts as missed). Most in a day: ${Math.max(...answers)}.` })),
    h('div', { class: 'card' },
      h('h2', { text: 'Words' }),
      progressBar(rep.words),
      h('p', { class: 'muted', text: countsWords(rep.words) }),
      h('h3', { text: 'Words known, day by day' }),
      known,
      legend(['c-mastered', 'mastered'], ['c-learning', 'learning']),
      h('p', { text: `A week ago: ${weekAgo.mastered} mastered · ${weekAgo.learning} learning.` }),
      h('p', { class: 'hint', text: `${plural(sum(d.slice(-7).map((x) => x.started)), 'word')} started in the last 7 days, ${sum(d.map((x) => x.started))} in the last ${BACK}. Each day’s count is rebuilt from your answers, so a word you forgot shows as learning again until you relearn it.`
        + (rep.unknown ? ` ${plural(rep.unknown, 'word')} left out: ${rep.unknown === 1 ? 'its' : 'their'} saved progress doesn’t match ${rep.unknown === 1 ? 'its' : 'their'} answers (for example, restored from an old backup).` : '') })),
    h('div', { class: 'card' },
      h('div', { class: 'top' }, h('h2', { text: 'Trouble words' }), h('span', { text: `last ${BACK} days` })),
      h('h3', { text: 'Most missed' }),
      rep.missed.length ? troubleList(rep.missed, (e) => `missed on ${plural(e.days, 'day')}`) : h('p', { class: 'muted', text: `Nothing to list: no misses in the last ${BACK} days that you haven’t got right since.` }),
      h('h3', { text: 'Slowest to answer' }),
      rep.slow.length ? troubleList(rep.slow, (e) => `${(e.ms / 1000).toFixed(1)} s`) : h('p', { class: 'muted', text: `No word typically takes ${SLOW / 1000} seconds or more.` }),
      words.length ? h('button', { type: 'button', class: 'primary drill', onclick: () => startPractice(app.pendingDrill) }, `Practice these · ${plural(words.length, 'word')}`) : null,
      h('p', { class: 'hint', text: `Most missed: the words missed on the most different days, latest first; a word leaves once you’ve got it right on ${RECOVERED} later days. Slowest: your typical time to the first response (a tap, a check, a flip), when it's ${SLOW / 1000} seconds or more over at least ${SLOW_MIN} answers; times are kept from version 0.8.0 on. Practice these is Practice again on these words: it never changes your schedule.` })),
  );
}

/** Practice these, after a reload: the trouble words worked out again. */
async function renderDrill() {
  const r = app.session;
  if (!r || r.mode !== 'practice' || r.hash !== '#drill') {
    const data = await loadAll();
    const src = drillSource(data, troubleWords(report({ ...data, settings: app.settings, now: Date.now() })));
    const queue = practiceOrder(src.cards, src.stateById, app.settings);
    if (!queue.length) { app.session = null; history.replaceState(null, '', '#progress'); await renderProgress(); return; }
    app.session = practiceSession(src, src.stateById, queue, 1, 0, queue.length);
  }
  drawReview();
}

// ---------- Today ----------
async function renderToday() {
  const now = Date.now();
  const data = await loadAll();
  const s = buildSession({ ...data, settings: app.settings, now });
  app.pending = s;

  let main;
  if (!data.cards.length) {
    main = noCardsYet();
  } else {
    let rest = null;
    if (!s.items.length) {
      const next = nextDue(data.states, app.settings);
      const when = next === null ? '' : next - now < 20 * 3600000 ? 'in ' + spanWords(next - now)
        : new Date(next).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
      rest = h('p', { class: 'muted', text: next === null ? 'Nothing to practise.' : `All done for now. Next card ${when}.` });
    }
    const ls = lists(data.cards, data.states, app.settings);
    main = h('div', { class: 'card' },
      h('div', { class: 'stats' }, stat(s.due, 'due'), stat(s.newCards, 'new'), stat(s.doneToday, 'answered today')),
      ls.length && app.settings.newPerDay > 0 ? newFromPicker(ls, s.newFrom) : null,
      s.newFrom && s.waiting === 0 ? h('p', { class: 'hint', text: `Every word in “${s.newFrom}” has been started. Pick another list for new words.` }) : null,
      s.items.length ? h('button', { type: 'button', class: 'primary wide', onclick: startSession }, `Start · ${s.items.length}`) : rest,
      app.settings.newPerDay === 0 ? h('p', { class: 'hint', text: 'New words are off (Settings).' }) : null);
  }

  const sl = slips(data.log, now).slice(0, 6);
  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Today' }), h('span', { text: `${APP} ${VERSION}` })),
    main,
    sl.length ? h('div', { class: 'card' },
      h('h2', { text: 'Your slips, last 7 days' }),
      h('ul', { class: 'slips' }, sl.map((x) => h('li', {}, h('span', { text: codeLabel(x.code) }), h('b', { text: String(x.n) }))))) : null,
    TEST ? h('button', { type: 'button', class: 'wide', onclick: makeAllDue }, 'Test: make every practised card due now') : null,
  );
}

/** The first MAX_LISTS lists, plus the chosen one if it's further down. */
function shownLists(ls, current) {
  const shown = ls.slice(0, MAX_LISTS);
  const cur = current && !shown.some((l) => l.tag === current) ? ls.find((l) => l.tag === current) : null;
  return cur ? [...shown, cur] : shown;
}

/** "New words from": all lists, or one (a tag). Words already started come back when due, whatever their list. */
function newFromPicker(ls, current) {
  const sel = h('select', { id: 't-from' },
    h('option', { value: '', selected: !current }, 'All lists'),
    shownLists(ls, current).map((l) => h('option', { value: l.tag, selected: l.tag === current }, `${l.tag} · ${l.waiting} not started`)));
  sel.addEventListener('change', async () => {
    app.settings.newFrom = sel.value;
    app.settings = sanitizeSettings(app.settings);
    await saveSettings();
    route();
  });
  return h('label', { class: 'check between from', for: 't-from' }, 'New words from', sel);
}

/** Add the sample deck (skipping words already here). */
async function loadSample(btn) {
  if (btn) btn.disabled = true;
  try {
    const existing = await db.all('cards');
    const { add } = planImport(existing, SAMPLE.map(([vi, en, note]) => ({ vi, en, note, tags: [SAMPLE_TAG] })));
    const now = Date.now(), order = maxOrder(existing) + 1;
    const recs = add.map((c, i) => sanitizeCard({ ...c, id: newId(now), added: now, order: order + i, source: 'sample' })).filter(Boolean);
    await db.batch(recs.map((r) => ({ store: 'cards', put: r })));
    requestPersist();
    toast(recs.length ? `Added ${plural(recs.length, 'sample word')}.` : 'The sample words are already here.');
    route();
  } finally { if (btn) btn.disabled = false; }
}

/** Test mode only: every practised item due now, to try a review session without waiting. */
async function makeAllDue() {
  const now = Date.now();
  const states = await db.all('states');
  await db.batch(states.map((s) => ({ store: 'states', put: { ...s, due: now - 1000 } })));
  toast(`${plural(states.length, 'item')} due now.`);
  route();
}

// ---------- Practice ----------
function newSession(s) { return { mode: 'review', items: s.items.slice(), answered: 0, right: 0, seen: new Set(), current: null, phase: 'ask', typed: '', mistakes: [], ui: null, undo: null }; }

/** Start from Today's button: draw the first card inside the tap, so it can be said aloud and the keyboard can open. */
function startSession() {
  if (!app.pending || !app.pending.items.length) return;
  app.session = newSession(app.pending);
  history.pushState(null, '', '#review');
  markTab('review');
  sayPrompt(app.session.items[0]);
  drawReview();
  settle();
}

async function renderReview() {
  if (!app.session || app.session.mode !== 'review') {
    const s = buildSession({ ...(await loadAll()), settings: app.settings, now: Date.now() });
    app.session = newSession(s);
  }
  drawReview();
}

function drawReview() {
  const r = app.session;
  if (!r.items.length) { drawDone(); return; }
  const input = h('input', {
    type: 'text', id: 'answer', lang: 'vi', maxlength: MAX_WORD, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
    spellcheck: 'false', enterkeyhint: 'go', 'aria-label': 'Type the Vietnamese', 'data-autofocus': true,
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    primary();
  });
  const learn = inRounds(r), practice = r.mode === 'practice';
  r.ui = {
    left: h('span', {}),
    progress: h('p', { class: 'hint round', hidden: !learn }),
    label: h('p', { class: 'kind' }),
    prompt: h('div', { class: 'prompt' }),
    choices: h('div', { class: 'choices' }),
    input,
    feedback: h('div', { class: 'feedback', 'aria-live': 'polite' }),
    buttons: h('div', { class: 'answers' }),
    tip: h('p', { class: 'hint tip' }),
    stamp: h('div', { class: 'stamp', 'aria-hidden': 'true' }),
    undo: h('button', { type: 'button', class: 'linkbtn', hidden: true, onclick: () => undo() }, '↶ Undo last answer'),
  };
  r.ui.card = h('div', { class: 'card review' }, r.ui.stamp, r.ui.label, r.ui.prompt, r.ui.choices, r.ui.input, r.ui.feedback, r.ui.buttons, r.ui.tip);
  watchMeaningSwipes(r.ui.card);
  setView(
    h('div', { class: 'top' }, h('h1', { text: practice ? 'Practice again' : learn ? 'Learn' : 'Practice' }), r.ui.left),
    r.ui.progress,
    r.ui.card,
    h('div', { class: 'foot' }, h('p', { class: 'hint' },
      learn ? h('a', { href: r.home || setHash('set', r.tag), text: 'Back to ' + (r.homeName || setName(r.tag)) }) : h('a', { href: '#today', text: 'Stop for now' }),
      practice ? ' · your schedule doesn’t change' : ' · answers are saved as you go'), r.ui.undo),
  );
  show(r.items[0]);
}

/** Learn and Practice again: rounds on a set, each question once a round, Continue instead of ratings. */
const inRounds = (r) => !!r && (r.mode === 'learn' || r.mode === 'practice');

// ---------- Meaning cards: tap to flip, swipe to rate ----------
const COARSE = () => matchMedia('(pointer: coarse)').matches;
const CALM = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The tip under a Meaning card: how to flip it, then how to rate it, by touch or by keys. */
function meaningTip(phase) {
  if (phase === 'ask') return COARSE() ? 'Tap the card to see the meaning.' : 'Space or Enter shows the meaning.';
  const hinted = !!(app.session && app.session.hinted);
  if (COARSE()) return hinted ? 'You used the sentence: swipe right = Hard · swipe left: Again.' : 'Swipe right: Good · swipe left: Again.';
  return 'Keys: 1 Again · 2 Hard · 3 Good · 4 Easy.' + (hinted ? ' Enter = Hard (you used the sentence).' : '');
}

/** Tap or swipe on a Meaning card. Before the flip, any tap or swipe shows the meaning; after it, a swipe rates (right = Good, or Hard after the sentence hint). */
function watchMeaningSwipes(card) {
  const live = () => { const r = app.session; return r && r.ui && r.ui.card === card && r.current && r.current.kind === 'mean' ? r : null; };
  watchSwipe(card, {
    enabled: () => !!live(),
    onTap: () => { const r = live(); if (r && r.phase === 'ask') reveal(); },
    onDrag: (dx) => {
      const r = live();
      if (r && r.phase === 'shown') dragLook(card, dx, r.hinted ? 'Hard' : 'Good', 'Again');
    },
    onCancel: () => settleCard(card),
    onSwipe: (dir) => {
      const r = live();
      if (!r) return;
      if (r.phase === 'ask') { settleCard(card); reveal(); return; }
      if (r.phase !== 'shown') { settleCard(card); return; }
      flyOff(card, dir === 'right' ? 1 : -1);
      answer(dir === 'right' ? okRating() : AGAIN, []); // inside the gesture, so the next word can be said aloud
    },
  });
}

/** A card following a sideways drag: it tilts, its edge colours, and a stamp says what letting go will do. */
function dragLook(card, dx, rightWord, leftWord) {
  card.classList.add('dragging');
  card.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
  const right = dx > 0;
  card.style.setProperty('--sure', String(Math.min(1, Math.abs(dx) / SWIPE_MIN))); // the stamp's opacity (app.css)
  card.classList.toggle('to-good', right);
  card.classList.toggle('to-again', !right);
  card.querySelector('.stamp').textContent = right ? rightWord : leftWord;
}

/** Put the card back in place: animated after a cancelled drag, at once when `now` (the next card is already on it). */
function settleCard(card, now = false) {
  if (now) card.classList.add('dragging'); else card.classList.remove('dragging');
  card.classList.remove('to-good', 'to-again');
  card.removeAttribute('style'); // drops the drag's transform and --sure; the CSS transition animates the way back
  card.querySelector('.stamp').textContent = '';
  if (now) requestAnimationFrame(() => card.classList.remove('dragging'));
}

/** A copy of the swiped card flies off the screen while the real one already shows the next card. */
function flyOff(card, dir) {
  const moved = card.style.transform;
  const box = card.getBoundingClientRect();
  const stampText = card.querySelector('.stamp').textContent;
  // copy before settling, with no inline style attribute anywhere in it (inline styles go through the CSSOM only)
  card.removeAttribute('style');
  const ghost = CALM() ? null : card.cloneNode(true);
  settleCard(card, true);
  if (!ghost) return;
  ghost.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id'));
  ghost.classList.remove('dragging', 'to-good', 'to-again');
  ghost.classList.add('ghost', dir > 0 ? 'to-good' : 'to-again');
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, transform: moved });
  ghost.style.setProperty('--sure', '1');
  ghost.querySelector('.stamp').textContent = stampText || (dir > 0 ? 'Good' : 'Again');
  document.body.append(ghost);
  ghost.getBoundingClientRect(); // start from where the finger let go
  ghost.style.transform = `translateX(${dir * Math.max(window.innerWidth, 400)}px) rotate(${dir * 14}deg)`;
  ghost.style.opacity = '0';
  setTimeout(() => ghost.remove(), 350);
}

/** Only the parts that are there: replaceChildren would write a missing one (null) out as the word "null". */
const present = (...parts) => parts.filter(Boolean);

const hearBtn = (text) => (currentVoice() ? h('button', { type: 'button', class: 'small', 'aria-label': 'Hear it', onclick: () => say(text) }, '🔊 Hear it') : null);

// ---------- Example sentences (v0.10.0) ----------
// A card can carry a sentence that uses its word (ex) and the sentence's English (exEn). After an answer the card shows
// both, the word in bold. Before one, the Sentence button shows the Vietnamese sentence as a hint: on a Writing card
// with the word blanked out (it is the answer), on a Meaning card read aloud too. A right answer after the hint counts
// as Hard, not Good, so the word comes back a little sooner, and the answer log marks it (hint). Once the sentence is
// on screen (after the hint on a Meaning card, after any answer), the button says it again, as often as you like
// (v0.10.1); after an answer that is no hint.

/** The sentence's text with the card's word in bold, or blanked out. */
function sentenceParts(card, blank = false) {
  const s = card.ex || '', w = findWord(s, card.vi);
  if (!w) return [s];
  return [s.slice(0, w.at), blank ? h('span', { class: 'blank', text: '…' }) : h('b', { text: s.slice(w.at, w.at + w.len) }), s.slice(w.at + w.len)];
}

/** The example under an answer; null when the card has none. */
const exampleBlock = (card) => (card.ex ? h('div', { class: 'example' },
  h('p', { class: 'ex-vi', lang: 'vi' }, sentenceParts(card)),
  card.exEn ? h('p', { class: 'ex-en', text: card.exEn }) : null) : null);

/** The example under a practice answer: the hint above (if shown) goes, so the sentence isn't there twice. */
function answerExample(card) {
  const r = app.session;
  if (r && r.ui) {
    r.ui.prompt.querySelectorAll('.hint-ex').forEach((e) => e.remove());
    sentenceReplays(true);
  }
  return exampleBlock(card);
}

/** The Sentence button on a question; null when the card has no sentence, or (Writing) the word can't be hidden in it. */
function sentenceBtn(item) {
  const card = item.card, blank = item.kind === 'spell';
  if (!card.ex || (blank && !findWord(card.ex, card.vi))) return null;
  return h('button', { type: 'button', class: 'small sentence', onclick: () => showSentence() }, '💬 Sentence');
}

/** The Sentence button once its sentence has been shown: it says it again (off when that can't be: no voice, or a Writing card still unanswered). */
function sentenceReplays(can) {
  app.session.ui.prompt.querySelectorAll('button.sentence').forEach((b) => {
    b.disabled = !can || !currentVoice();
    if (can) { b.textContent = '🔊 Sentence'; b.setAttribute('aria-label', 'Hear the sentence'); }
  });
}

/** The Sentence button (or S): before an answer, the hint: the sentence under the word, above any choices. After that, it says the sentence again. */
function showSentence() {
  const r = app.session;
  if (!r || !r.current || !r.current.card.ex) return;
  const card = r.current.card, asking = ['ask', 'pick', 'mpick'].includes(r.phase), blank = asking && r.current.kind === 'spell';
  if (!asking || r.hinted) { // a tap to hear it again; never on an unanswered Writing card, where it would say the answer
    if (!blank) say(card.ex);
    if (!asking && !r.ui.input.hidden) r.ui.input.focus({ preventScroll: true });
    return;
  }
  r.hinted = true;
  sentenceReplays(!blank);
  r.ui.prompt.append(h('p', { class: 'ex-vi hint-ex', lang: 'vi' }, sentenceParts(card, blank)));
  if (!blank && app.settings.sayPrompt) say(card.ex);
  if (blank && !r.ui.input.hidden) r.ui.input.focus({ preventScroll: true });
}

/** The rating a right answer gets: Good, or Hard after the sentence hint. */
const okRating = () => (app.session && app.session.hinted ? HARD : GOOD);

function sayPrompt(item) {
  if (item && app.settings.sayPrompt) say(item.card.vi);
}

function show(item) {
  const r = app.session, ui = r.ui;
  r.current = item;
  r.phase = 'ask';
  r.typed = '';
  r.mistakes = [];
  r.choice = null;
  r.hinted = false; // the sentence hint (v0.10.0)
  r.clock = startClock();
  ui.left.textContent = `${r.items.length} left`;
  if (r.mode === 'learn') {
    const p = progress(r.cards, r.stateById, kindsOn());
    ui.progress.textContent = `Round ${r.round} · ${p.mastered} of ${p.words} mastered · ${newToday(r.stateById)} new today`;
  } else if (r.mode === 'practice') ui.progress.textContent = `Round ${r.round} · ${r.done} of ${plural(r.total, 'word')} practised`;
  ui.feedback.replaceChildren();
  ui.choices.replaceChildren();
  ui.card.classList.toggle('swipeable', item.kind === 'mean');
  ui.tip.textContent = item.kind === 'mean' ? meaningTip('ask') : '';
  ui.undo.hidden = !r.undo;
  const tags = item.card.tags.length ? h('small', { class: 'muted', text: item.card.tags.join(' · ') }) : null;
  const mc = inRounds(r) && item.kind === 'mean' ? meaningChoices(item.card, r.pool) : null;
  const choice = item.kind === 'spell' && item.state === null && app.settings.pickFirst ? spellingChoices(item.card.vi) : null;
  r.how = mc || choice ? 'pick' : item.kind === 'spell' ? 'type' : 'self'; // for the answer log
  if (mc) showMeaningPick(item, mc, tags);
  else if (choice) showPick(item, choice, tags);
  else if (item.kind === 'spell') {
    ui.label.textContent = 'Write it in Vietnamese';
    ui.prompt.replaceChildren(h('p', { class: 'en', text: item.card.en || '(no meaning on this card: listen)' }), h('div', { class: 'row' }, hearBtn(item.card.vi), sentenceBtn(item), tags));
    ui.input.hidden = false;
    ui.input.value = '';
    ui.input.placeholder = 'Type the Vietnamese';
    ui.buttons.replaceChildren(
      h('button', { type: 'button', class: 'primary', onclick: () => doCheck() }, 'Check'),
      h('button', { type: 'button', onclick: () => dontKnow() }, 'Don’t know'));
    ui.input.focus({ preventScroll: true });
  } else {
    ui.label.textContent = 'What does it mean?';
    ui.prompt.replaceChildren(h('p', { class: 'vi', lang: 'vi', text: item.card.vi }), h('div', { class: 'row' }, hearBtn(item.card.vi), sentenceBtn(item), tags));
    ui.input.hidden = true;
    ui.buttons.replaceChildren(h('button', { type: 'button', class: 'primary', onclick: () => reveal() }, 'Show the meaning'));
  }
}

// ---------- New words: pick the spelling first ----------
// A Writing card seen for the first time offers its word among look-alikes (hỏi / ngã swapped, d / gi, n / ng…).
// The right one counts as Good, so the card comes back in a few minutes to be typed; a wrong one names the slip,
// asks for the word typed once, and counts as Again (like a miss when typing).

function showPick(item, choice, tags) {
  const r = app.session, ui = r.ui;
  r.phase = 'pick';
  r.choice = choice;
  const keys = !COARSE();
  ui.label.textContent = 'New word: pick the spelling';
  ui.prompt.replaceChildren(h('p', { class: 'en', text: item.card.en || '(no meaning on this card: listen)' }), h('div', { class: 'row' }, hearBtn(item.card.vi), sentenceBtn(item), tags));
  ui.choices.replaceChildren(...choice.options.map((o, i) => h('button', { type: 'button', class: 'choice', lang: 'vi', 'data-o': o, onclick: () => pick(o) },
    keys ? h('small', { text: String(i + 1) }) : null, h('span', { text: o }))));
  ui.choices.classList.toggle('long', choice.options.some((o) => o.length > 12)); // long phrases: one per row
  ui.input.hidden = true;
  ui.buttons.replaceChildren(h('button', { type: 'button', onclick: () => dontKnow() }, 'Don’t know'));
  ui.tip.textContent = 'You type it when it comes back.' + (keys ? ` Keys: 1–${choice.options.length}.` : '');
}

// ---------- Learn: pick the meaning ----------
// In Learn, a Meaning item is a choice of four meanings (the others from the set). Right counts as Good, wrong or
// Don't know as Again, so two right picks in a row take it past its learning steps.

function showMeaningPick(item, choice, tags) {
  const r = app.session, ui = r.ui;
  r.phase = 'mpick';
  r.choice = choice;
  const keys = !COARSE();
  ui.card.classList.remove('swipeable');
  ui.label.textContent = 'Pick the meaning';
  ui.prompt.replaceChildren(h('p', { class: 'vi', lang: 'vi', text: item.card.vi }), h('div', { class: 'row' }, hearBtn(item.card.vi), sentenceBtn(item), tags));
  ui.choices.replaceChildren(...choice.options.map((o, i) => h('button', { type: 'button', class: 'choice meaning', 'data-o': o, onclick: () => pickMeaning(o) },
    keys ? h('small', { text: String(i + 1) }) : null, h('span', { text: o }))));
  ui.choices.classList.add('long');
  ui.input.hidden = true;
  ui.buttons.replaceChildren(h('button', { type: 'button', onclick: () => meaningMiss(null) }, 'Don’t know'));
  ui.tip.textContent = keys ? `Keys: 1–${choice.options.length}.` : '';
}

function pickMeaning(opt) {
  const r = app.session;
  if (!r || r.phase !== 'mpick') return;
  stopClock(r.clock);
  r.typed = opt;
  if (opt === r.choice.answer) { toast(`✓ ${opt}`, 1500); answer(okRating(), []); return; }
  meaningMiss(opt);
}

/** A wrong pick (or Don't know): show the right meaning; Continue counts it as Again. */
function meaningMiss(picked) {
  const r = app.session;
  if (!r || r.phase !== 'mpick') return;
  stopClock(r.clock); // Don't know is a response too
  const card = r.current.card, ui = r.ui;
  r.phase = 'mwrong';
  markChoices(picked);
  ui.feedback.replaceChildren(...present(
    picked ? h('p', { class: 'bad', text: '✗ Not quite' }) : null,
    h('p', { class: 'en', text: card.en }),
    card.note ? h('p', { class: 'muted', lang: 'vi', text: card.note }) : null,
    answerExample(card)));
  ui.tip.textContent = '';
  ui.buttons.replaceChildren(h('button', { type: 'button', class: 'primary', onclick: () => answer(AGAIN, []) }, 'Continue'));
}

/** The button that moves on after a miss: Again with when it comes back (Today), or Continue (Learn). */
function missBtn(p) {
  return inRounds(app.session) ? h('button', { type: 'button', class: 'primary', onclick: () => answer(AGAIN, app.session.mistakes) }, 'Continue')
    : ratingBtn(AGAIN, 'Again', p[AGAIN], 'primary');
}

/** Grey out the choices and colour the right one (and the one picked, if wrong). */
function markChoices(picked) {
  const r = app.session;
  for (const b of r.ui.choices.querySelectorAll('button')) {
    const o = b.getAttribute('data-o');
    b.disabled = true;
    if (o === r.choice.answer) b.classList.add('is-right');
    else if (o === picked) b.classList.add('is-wrong');
  }
}

function pick(opt) {
  const r = app.session;
  if (!r || r.phase !== 'pick') return;
  stopClock(r.clock);
  const card = r.current.card, ui = r.ui;
  r.typed = opt;
  const res = check(card.vi, opt);
  if (res.ok) { toast(`✓ ${opt}`, 1500); answer(okRating(), []); return; } // on to the next card inside this tap
  r.phase = 'wrong';
  r.mistakes = res.mistakes.map((m) => m.code);
  if (app.settings.sayAnswer) say(card.vi);
  markChoices(opt);
  const p = previewNow(r.current);
  ui.feedback.replaceChildren(...present(
    h('p', { class: 'bad', text: '✗ Not quite' }),
    res.mistakes.length ? h('ul', { class: 'mistakes' }, res.mistakes.map((m) => h('li', { lang: 'vi', text: m.text }))) : null,
    card.note ? h('p', { class: 'muted', lang: 'vi', text: card.note }) : null,
    answerExample(card)));
  ui.tip.textContent = '';
  ui.input.hidden = false;
  ui.input.value = '';
  ui.input.placeholder = 'Type it once, correctly';
  ui.input.focus({ preventScroll: true });
  ui.buttons.replaceChildren(missBtn(p));
}

/** Enter in the answer box does the main thing for the moment. */
function primary() {
  const r = app.session;
  if (!r || !r.current) return;
  if (r.phase === 'ask') { if (r.current.kind === 'spell') doCheck(); else reveal(); }
  else if (r.phase === 'right') answer(okRating(), []);
  else if (r.phase === 'wrong') retype();
  else if (r.phase === 'mwrong') answer(AGAIN, []);
}

const answerLine = (card) => h('div', { class: 'answer' },
  h('p', { class: 'vi', lang: 'vi', text: card.vi }),
  card.note ? h('p', { class: 'muted', lang: 'vi', text: card.note }) : null,
  answerExample(card));

function ratingBtn(rating, label, ms, cls) {
  return h('button', { type: 'button', class: cls || null, onclick: () => answer(rating, rating === AGAIN ? app.session.mistakes : []) },
    h('span', { text: label }), ms === undefined ? null : h('small', { text: spanWords(ms) }));
}

const previewNow = (item) => { const now = Date.now(); return preview(item.state || freshState(item.card.id, item.kind, now), now); };

function doCheck() {
  const r = app.session, card = r.current.card, ui = r.ui;
  const typed = ui.input.value;
  if (!typed.trim()) { dontKnow(); return; }
  stopClock(r.clock);
  const res = check(card.vi, typed);
  r.typed = typed;
  if (app.settings.sayAnswer) say(card.vi);
  const p = previewNow(r.current);
  if (res.ok) {
    r.phase = 'right';
    ui.feedback.replaceChildren(
      h('p', { class: 'ok', text: '✓ Right' + (res.also ? ` (the card spells it ${res.also})` : '') }),
      answerLine(card));
    if (inRounds(r)) ui.buttons.replaceChildren(h('button', { type: 'button', class: 'primary', onclick: () => answer(okRating(), []) }, 'Continue'));
    else ui.buttons.replaceChildren(ratingBtn(HARD, 'Hard', p[HARD], r.hinted ? 'primary' : null), ratingBtn(GOOD, 'Good', p[GOOD], r.hinted ? null : 'primary'), ratingBtn(EASY, 'Easy', p[EASY]));
  } else {
    r.phase = 'wrong';
    r.mistakes = res.mistakes.map((m) => m.code);
    const compare = h('p', { class: 'compare vi', lang: 'vi' });
    res.perSyllable.forEach((s, i) => {
      if (i) compare.append(' ');
      compare.append(h('span', { class: s.ok ? 's-ok' : 's-bad', text: s.expected }));
    });
    ui.feedback.replaceChildren(...present(
      h('p', { class: 'bad', text: '✗ Not quite' }),
      res.perSyllable.length ? compare : answerLine(card),
      h('p', { class: 'muted' }, 'You wrote: ', h('span', { class: 'typed', lang: 'vi', text: typed })),
      res.mistakes.length ? h('ul', { class: 'mistakes' }, res.mistakes.map((m) => h('li', { lang: 'vi', text: m.text }))) : null,
      card.note ? h('p', { class: 'muted', lang: 'vi', text: card.note }) : null,
      answerExample(card)));
    ui.input.value = '';
    ui.input.placeholder = 'Type it once, correctly';
    ui.buttons.replaceChildren(missBtn(p), h('button', { type: 'button', onclick: () => answer(okRating(), []) }, 'I was right'));
  }
}

function dontKnow() {
  const r = app.session, card = r.current.card, ui = r.ui;
  stopClock(r.clock);
  r.phase = 'wrong';
  r.mistakes = [];
  r.typed = '';
  if (app.settings.sayAnswer) say(card.vi);
  const p = previewNow(r.current);
  ui.feedback.replaceChildren(answerLine(card), h('p', { class: 'hint', text: 'Type it once to fix it in your hands, then press Enter.' }));
  if (r.choice) markChoices(null);
  ui.tip.textContent = '';
  ui.input.hidden = false;
  ui.input.value = '';
  ui.input.placeholder = 'Type it once, correctly';
  ui.input.focus({ preventScroll: true });
  ui.buttons.replaceChildren(missBtn(p));
}

/** After a miss, typing the word once correctly moves on (as Again); a wrong copy says so and waits. */
function retype() {
  const r = app.session, ui = r.ui;
  const v = ui.input.value;
  if (!v.trim() || check(r.current.card.vi, v).ok) { answer(AGAIN, r.mistakes); return; }
  toast('Not yet: compare it with the answer above.', 2500);
}

function reveal() {
  const r = app.session, card = r.current.card, ui = r.ui;
  stopClock(r.clock); // the time to recall: until the meaning is shown
  r.phase = 'shown';
  const p = r.mode === 'practice' ? {} : previewNow(r.current); // Practice again schedules nothing: no times on the buttons
  ui.feedback.replaceChildren(...present(h('p', { class: 'en', text: card.en || '(no meaning on this card)' }), card.note ? h('p', { class: 'muted', lang: 'vi', text: card.note }) : null, answerExample(card)));
  ui.buttons.replaceChildren(ratingBtn(AGAIN, 'Again', p[AGAIN]), ratingBtn(HARD, 'Hard', p[HARD], r.hinted ? 'primary' : null), ratingBtn(GOOD, 'Good', p[GOOD], r.hinted ? null : 'primary'), ratingBtn(EASY, 'Easy', p[EASY]));
  ui.tip.textContent = meaningTip('shown');
}

/** Record an answer, then show the next item at once (saying it inside this tap) and save in the background. */
function answer(rating, mistakes) {
  const r = app.session;
  if (!r || !r.current) return;
  const item = r.current, now = Date.now(), practice = r.mode === 'practice';
  // Practice again keeps the answer in the log only: the schedule (the item's state) stays as it was
  const next = practice ? null : rate(item.state || freshState(item.card.id, item.kind, now), rating, now);
  const entry = { id: newId(now), key: item.key, at: now, rating, mistakes, answer: (r.typed || '').slice(0, 200), via: VIA_OF[r.mode], how: r.how, ...timeOf(r.clock), ...(r.hinted ? { hint: true } : {}) };
  const wasSeen = r.seen.has(item.key), rightAdded = !wasSeen && rating >= HARD && !mistakes.length ? 1 : 0;
  const missedAdded = practice && rating === AGAIN && !r.missed.includes(item.card.id);
  // one step of undo: everything needed to put this answer back as if it had not been given
  r.undo = { items: r.items, item, before: item.state, after: next, logId: entry.id, wasSeen, rightAdded, rating, missedAdded };
  r.answered++;
  r.right += rightAdded;
  r.seen.add(item.key);
  if (missedAdded) r.missed.push(item.card.id); // back first next round
  if (r.mode === 'learn') { // each item once a round; the next round asks again what isn't mastered yet
    r.stateById.set(next.id, next);
    r.items = r.items.slice(1);
  } else if (practice) r.items = r.items.slice(1);
  else r.items = requeue(r.items.slice(1), item, next, now);
  r.current = null;
  save([...(next ? [{ store: 'states', put: next }] : []), { store: 'log', put: entry }], 'Couldn’t save that answer: ');
  if (r.items.length) { sayPrompt(r.items[0]); show(r.items[0]); } else drawDone();
}

/** Write in the background; holds off an update's reload until it's done. (Writes run in the order they're made.) */
function save(ops, failMsg) {
  app.busy = true;
  if (ops.some((o) => o.store === 'log')) cloudAfterAnswer();
  db.batch(ops)
    .then(requestPersist)
    .catch((e) => toast(failMsg + ((e && e.message) || e), 8000))
    .finally(() => { app.busy = false; });
}

const RATING_WORDS = { [AGAIN]: 'Again', [HARD]: 'Hard', [GOOD]: 'Good', [EASY]: 'Easy' };

/**
 * Take back the last answer of this session: the card's schedule goes back to what it was (a card that was new is new
 * again), the answer leaves the log, and the card is shown again. One step only: undo, then answer, then undo again.
 */
function undo() {
  const r = app.session, u = r && r.undo;
  if (!u) return;
  r.undo = null;
  r.items = u.items;
  r.answered--;
  r.right -= u.rightAdded;
  if (!u.wasSeen) r.seen.delete(u.item.key);
  if (u.missedAdded) r.missed = r.missed.filter((id) => id !== u.item.card.id);
  if (!u.after) save([{ store: 'log', del: u.logId }], 'Couldn’t undo: '); // Practice again: only the log changed
  else {
    if (r.stateById) { if (u.before) r.stateById.set(u.before.id, u.before); else r.stateById.delete(u.after.id); }
    save([{ store: 'log', del: u.logId }, u.before ? { store: 'states', put: u.before } : { store: 'states', del: u.after.id }], 'Couldn’t undo: ');
  }
  toast(`Took back “${RATING_WORDS[u.rating]}” on ${u.item.card.vi}.`, 2500);
  sayPrompt(r.items[0]);
  if (r.ui && r.ui.card.isConnected) show(r.items[0]);
  else { drawReview(); settle(); } // from the Done screen
}

/**
 * Keys on a computer. Picking a spelling: 1–4. Meaning cards: Space or Enter shows the meaning, then 1–4 rate it
 * (Enter = Good, or Hard after the sentence hint). S shows the example sentence, then says it again. Ctrl+Z or ⌘Z
 * takes back the last answer, except while the answer box has text in it (there it undoes typing, as usual).
 */
function onKey(e) {
  if (/^#flash(\/|$)/.test(location.hash)) { flashKey(e); return; }
  const r = app.session;
  if (!r || !r.ui || !/^#(review|learn|practice|drill)(\/|$)/.test(location.hash) || e.isComposing || e.keyCode === 229 || e.altKey) return;
  const at = e.target instanceof Element ? e.target : null;
  const inBox = at && at.closest('input, textarea, select');
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    if (r.undo && !(inBox && inBox.value)) { e.preventDefault(); undo(); }
    return;
  }
  if (e.ctrlKey || e.metaKey || inBox || (at && at.closest('button, a'))) return;
  if (!r.current || e.repeat) return; // the done screen has no question; a held key answers once
  if (e.key.toLowerCase() === 's' && !e.shiftKey && r.ui.prompt.querySelector('button.sentence:not(:disabled)')) {
    e.preventDefault();
    showSentence();
    return;
  }
  if (r.phase === 'pick' && /^[1-9]$/.test(e.key)) {
    const o = r.choice.options[Number(e.key) - 1];
    if (o) { e.preventDefault(); pick(o); }
    return;
  }
  if (r.phase === 'mpick' && /^[1-9]$/.test(e.key)) {
    const o = r.choice.options[Number(e.key) - 1];
    if (o) { e.preventDefault(); pickMeaning(o); }
    return;
  }
  if (r.phase === 'mwrong' && e.key === 'Enter') { e.preventDefault(); answer(AGAIN, []); return; }
  if (!r.current || r.current.kind !== 'mean') return;
  if (r.phase === 'ask' && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); reveal(); }
  else if (r.phase === 'shown' && /^[1-4]$/.test(e.key)) { e.preventDefault(); answer(Number(e.key), []); }
  else if (r.phase === 'shown' && e.key === 'Enter') { e.preventDefault(); answer(okRating(), []); }
}

function drawDone() {
  const r = app.session; // kept until you leave practice, so the last answer can still be undone from here
  if (r && r.mode === 'learn') { roundEnd(); return; }
  if (r && r.mode === 'practice') { drawPracticeDone(); return; }
  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Done for now' })),
    h('div', { class: 'card' },
      r && r.answered ? h('p', { text: `${plural(r.answered, 'answer')} · ${r.right} of ${r.seen.size} right the first time.` }) : h('p', { text: 'Nothing is due right now.' }),
      h('div', { class: 'row' },
        h('a', { class: 'btn primary', href: '#today' }, 'Back to Today'),
        r && r.undo ? h('button', { type: 'button', onclick: () => undo() }, '↶ Undo last answer') : null)),
  );
}

// ---------- Cards ----------
async function renderCards() {
  const [cards, states] = await Promise.all([db.all('cards'), db.all('states')]);
  cards.sort(byOrder);
  const started = new Set(states.map((s) => s.card));
  const q = h('input', { type: 'search', id: 'q', placeholder: 'Search (marks optional)', 'aria-label': 'Search cards', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
  q.value = app.cardQuery;
  const list = growingList('cards', 'cards', (c) => h('li', {},
    h('a', { class: 'grow cardlink', href: '#card/' + encodeURIComponent(c.id) },
      h('p', { class: 'w', lang: 'vi', text: c.vi }),
      h('small', { text: [c.en, c.tags.join(', ')].filter(Boolean).join(' · ') })),
    started.has(c.id) ? null : h('small', { class: 'pill', text: 'new' })),
  (n, total) => (n < total ? shownOf(n, total) : plain(q.value) ? `${total} found.` : ''));
  const draw = (fresh) => {
    app.cardQuery = q.value;
    const k = plain(q.value);
    list.show(k ? cards.filter((c) => plain(c.vi).includes(k) || plain(c.en).includes(k) || c.tags.some((t) => plain(t).includes(k))) : cards, fresh);
  };
  q.addEventListener('input', () => draw(true));
  draw(false);
  app.here = { hash: '#cards', name: 'Cards' };

  const picker = (label, then) => {
    const input = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain', 'aria-label': label });
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      input.value = '';
      if (f) await then(f);
    });
    return input;
  };
  const hasSample = cards.some((c) => c.source === 'sample');
  // With cloud sync on, the master list comes from the repository by itself, so the file version of Sync lists is
  // left out (a picked file could only be an older copy). The file tools sit closed under the search, not after the
  // list: the list loads more as you scroll, so its end keeps moving. An empty deck opens them.
  const cloudOn = !!(await cloudSetup());
  const files = h('details', { class: 'card files', open: !cards.length },
    h('summary', { text: cloudOn ? 'Files: import or export a CSV' : 'Files: import, export, sync lists' }),
    h('div', { class: 'row' },
      h('label', { class: 'btn file' }, 'Import CSV…', picker('Import cards from a CSV file', importCsv)),
      cloudOn ? null : h('label', { class: 'btn file' }, 'Sync lists…', picker('Sync lists from a master list file', syncCsv)),
      cards.length ? h('button', { type: 'button', onclick: (e) => exportCsv(e.currentTarget, cards) }, 'Export CSV') : null,
      hasSample ? null : h('button', { type: 'button', onclick: (e) => loadSample(e.currentTarget) }, 'Add sample words')),
    h('p', { class: 'hint', text: 'CSV columns: vi, en, note, tags (a header row with those names, or Vietnamese / English / Notes / Section). A word already here isn’t added twice; it joins the file’s lists (its tags).' }),
    h('p', { class: 'hint', text: cloudOn
      ? 'Your master list syncs by itself from your repository (Settings → Cloud sync), so there’s no Sync lists button here.'
      : 'Sync lists: pick your master list file and your cards change to match it: new words, meanings, notes, lists and order. You see what changes first. Words the file leaves out stay; only words marked in its delete column are deleted. Every word kept keeps its practice history.' }));
  const add = h('a', { class: 'btn primary', href: '#card/new' }, 'Add a word');

  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Cards' }), h('span', { text: plural(cards.length, 'card') })),
    h('div', { class: 'row searchrow' }, cards.length ? h('div', { class: 'grow' }, q) : null, add),
    files,
    list.els,
  );
}

async function importCsv(f) {
  if (f.size > 5 * 1024 * 1024) { toast('That file is larger than 5 MB: too big for a word list.'); return; }
  const { cards: incoming, skipped, header, cut } = cardsFromCsv(await f.text());
  const existing = await db.all('cards');
  const { add, dupes, tagged } = planImport(existing, incoming);
  if (!add.length && !tagged.length) {
    const extra = [dupes ? `${dupes} already here` : '', skipped ? `${skipped} unreadable` : ''].filter(Boolean).join(', ');
    toast(`Nothing new to add${extra ? ` (${extra})` : ''}.`, 6000);
    return;
  }
  const names = joinedNames(existing, tagged);
  const joins = tagged.length === 1 ? 'joins' : 'join';
  const say = [
    add.length ? `Add ${plural(add.length, 'card')}.` : 'No new words.',
    dupes ? `Already here: ${plural(dupes, 'word')}, not added twice.` : '',
    tagged.length ? `${tagged.length} of them ${joins} ${names}; their meaning, note and practice stay as they are.` : '',
    skipped ? `Left out: ${skipped} unreadable.` : '',
    cut ? CUT_NOTE : '',
  ].filter(Boolean).join(' ');
  const how = header ? '' : '\n\nNo header row found, so the columns were read as: Vietnamese, meaning, note, tags.';
  if (!confirm(`${say}${how}\n\nGo ahead?`)) return;
  const now = Date.now(), order = maxOrder(existing) + 1;
  const recs = add.map((c, i) => sanitizeCard({ ...c, id: newId(now), added: now, order: order + i, source: 'import' })).filter(Boolean);
  const upd = tagged.map((c) => sanitizeCard(c)).filter(Boolean);
  if (!(await write([...recs, ...upd].map((r) => ({ store: 'cards', put: r })), 'Couldn’t import'))) return;
  requestPersist();
  toast([recs.length ? `Added ${plural(recs.length, 'card')}.` : '', upd.length ? `${plural(upd.length, 'word')} already here joined ${names}.` : ''].filter(Boolean).join(' '), 6000);
  route();
}

/**
 * Sync lists: make the cards match a master list (csv.planSync), from a file picked here or from cloud sync. Says what
 * will change first. Deletes only the words the list marks in its delete column, naming them first (with their
 * practice states, as deleteCard does); every other word's practice history stays (it's kept by the card's id, which
 * a synced word keeps). syncPlan works it out, syncSay puts it in words, applySync writes it.
 */
async function syncCsv(f) {
  if (f.size > 5 * 1024 * 1024) { toast('That file is larger than 5 MB: too big for a word list.'); return; }
  const plan = await syncPlan(await f.text());
  if (plan.error) { toast(plan.error, 6000); return; }
  const name = shortText(f.name, 60);
  if (plan.inStep) { toast([`Already in step with “${name}”.`, ...plan.notes].join(' '), plan.notes.length ? 10000 : 4000); return; }
  if (!confirm(syncSay(plan, name))) return;
  if (await applySync(plan, 'Synced')) route();
}

/** A list's text → { read (csv.cardsFromCsv's result), p (csv.planSync's plan), inStep, notes } or { error }. */
async function syncPlan(text, baseText = null) {
  const read = cardsFromCsv(text);
  if (!read.header || !read.cards.length) return { error: 'Sync needs a list file with a header row (vi, en, note, tags) and at least one word.' };
  const existing = (await db.all('cards')).sort(byOrder);
  const p = planSync(existing, read.cards, read.cols, baseText === null ? null : cardsFromCsv(baseText).cards);
  const n = p.counts;
  const inStep = !p.add.length && !n.spelling && !n.meaning && !n.note && !n.clearMeaning && !n.clearNote && !n.lists && !p.order && !n.remove && !n.example && !n.clearExample;
  // things worth knowing even when nothing changes
  const notes = [
    p.unmatched.length ? `Marked for deletion but not here, so nothing to delete: ${nameList(p.unmatched)}.` : '',
    read.odd.length ? `${plural(read.odd.length, 'row')} ${read.odd.length === 1 ? 'has' : 'have'} a delete mark that isn’t x or yes (such as “${shortText(read.odd[0], 20)}”): kept, not deleted.` : '',
    read.skipped ? `Left out: ${read.skipped} unreadable.` : '',
    read.cut ? CUT_NOTE : '',
  ].filter(Boolean);
  return { read, p, inStep, notes, size: existing.length };
}

/** The confirm text for a plan: what it adds, changes, clears and deletes. name: the list file's name. */
function syncSay({ read, p, notes }, name) {
  const n = p.counts;
  const changed = [['spelling', n.spelling], ['meaning', n.meaning], ['note', n.note], ['sentence', n.example]].filter(([, k]) => k).map(([w, k]) => plural(k, w));
  const cleared = [['meaning', n.clearMeaning], ['note', n.clearNote], ['sentence', n.clearExample]].filter(([, k]) => k).map(([w, k]) => plural(k, w));
  const absent = [['en', 'meanings'], ['note', 'notes'], ['tags', 'lists'], ['ex', 'sentences']].filter(([k]) => !read.cols.includes(k)).map(([, w]) => w);
  const top = [...p.lists].sort((a, b) => b.plus + b.minus - (a.plus + a.minus)).slice(0, 6)
    .map((l) => `“${l.tag}” ${[l.plus ? '+' + l.plus : '', l.minus ? '−' + l.minus : ''].filter(Boolean).join(' ')}`);
  const doomed = [...new Set(p.remove.map((c) => c.vi))];
  const copies = n.remove > doomed.length ? ` (${n.remove} cards, counting copies)` : '';
  const say = [
    `Sync with “${name}”:`,
    n.remove ? `⚠ Delete ${plural(doomed.length, 'word')}${copies} and ${n.remove === 1 ? 'its' : 'their'} practice history: ${nameList(doomed)}.` : '',
    p.add.length ? `• Add ${plural(p.add.length, 'new word')}.` : '• No new words.',
    changed.length ? `• Change ${changed.join(', ')}.` : '',
    cleared.length ? `• Clear ${cleared.join(', ')} (blank in the file).` : '',
    absent.length ? `• The file has no column for ${absent.join(' or ')}: ${absent.length === 1 ? 'they stay' : 'those stay'} as they are here.` : '',
    top.length ? `• Lists: ${top.join(', ')}${p.lists.length > 6 ? `, and ${p.lists.length - 6} more` : ''}.` : '',
    !p.add.length && !changed.length && !cleared.length && !top.length && !n.remove ? '• Only the order changes.' : '',
    p.notInFile ? `• ${plural(p.notInFile, 'word')} here ${p.notInFile === 1 ? 'isn’t' : 'aren’t'} in the file: kept, after the file’s words.` : '',
    ...notes.map((x) => `• ${x}`),
  ].filter(Boolean).join('\n');
  const end = n.remove
    ? 'Only the marked words are deleted; a backup made before now is the only way to get them back. Every other word keeps its practice history. Go ahead?'
    : 'No word is deleted, and practice history stays. Go ahead?';
  return `${say}\n\n${end}`;
}

/** Write a plan in one transaction and say what happened (label starts the message). false if the write failed. */
async function applySync({ p }, label) {
  const now = Date.now();
  const recs = p.add.map((c) => sanitizeCard({ ...c, id: newId(now), added: now, source: 'sync' })).filter(Boolean);
  const upd = p.update.map((c) => sanitizeCard(c)).filter(Boolean);
  const dels = p.remove.flatMap((c) => [{ store: 'cards', del: c.id }, ...KINDS.map((k) => ({ store: 'states', del: `${c.id}:${k}` }))]);
  if (!(await write([...[...recs, ...upd].map((r) => ({ store: 'cards', put: r })), ...dels], 'Couldn’t sync'))) return false;
  requestPersist();
  toast(`${label}: ${[plural(recs.length, 'new word'), `${plural(upd.length, 'word')} updated or moved`, p.counts.remove ? `${p.counts.remove} deleted` : ''].filter(Boolean).join(', ')}.`, 6000);
  return true;
}

// ---------- cloud sync (cloud.js): off until an access key is added in Settings ----------
const CLOUD_EVERY = 5 * 60 * 1000; // coming back to the app syncs again at most this often
const CLOUD_AFTER_ANSWER = 5 * 60 * 1000; // progress goes up this long after the last answer (and when the app is put away)
const PRACTICE = ['review', 'learn', 'practice', 'drill', 'flash'];
const routeKey = () => (location.hash.slice(1) || 'sets').split('/')[0];
const when = (t) => (t ? new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'at an unknown time');
const errorWords = (e) => (e && e.name === 'AbortError' ? 'GitHub didn’t answer in time.' : String((e && e.message) || e).slice(0, 300));

/** The saved repository and key, checked again (a stored value is untrusted too), or null when sync is off. */
async function cloudSetup() {
  const c = await db.getKv('cloud', null);
  const repo = c ? repoName(c.repo) : '', key = c ? keyOf(c.key) : '';
  return repo && key ? { repo, key } : null;
}

const cloudState = async () => { const s = await db.getKv('cloudState', null); return s && typeof s === 'object' ? s : {}; };
/** The list as it was last applied here (planSync's base), or null: none since connecting. */
const cloudBase = async () => { const t = await db.getKv('cloudBase', null); return typeof t === 'string' ? t : null; };

/** Run fn holding the sync lock (so it can't cross a sync under way); false, with a word, if a sync holds it. */
async function cloudLocked(fn) {
  if (app.cloudBusy) { toast('Cloud sync is busy: try again in a moment.', 4000); return false; }
  app.cloudBusy = true;
  try { return (await fn()) !== false; } finally { app.cloudBusy = false; }
}

/**
 * Bring the list in and send progress out. auto: on opening, coming back or coming online (quiet unless something
 * changes); otherwise Sync now (says what happened). Never while practising: it waits for the next page. Only what
 * the list changed since it was last applied comes in (planSync's base), and an update that deletes words or is big
 * (cloud.needsReview) waits in app.cloudPending for a tap (Sets page, Settings); Sync now asks right away.
 */
async function cloudSync(auto) {
  if (app.cloudBusy) { if (!auto) toast('Already syncing…', 3000); return; }
  app.cloudBusy = true; // before any wait, so two wake-ups can't both start a sync
  let changed = false, review = false, state;
  try {
    const setup = await cloudSetup();
    if (!setup || (auto && navigator.onLine === false)) return;
    if (auto && PRACTICE.includes(routeKey())) { app.cloudDue = true; return; }
    app.cloudDue = false;
    app.cloudLast = Date.now();
    state = await cloudState();
    try {
      const text = await readMaster(setup, app.cloudFetch);
      const base = await cloudBase();
      const plan = await syncPlan(text, base);
      if (plan.error) throw new Error(`${MASTER}: ${plan.error}`);
      app.cloudPending = null;
      if (plan.inStep) await db.setKv('cloudBase', text);
      else if (needsReview(plan.p, plan.read, { first: base === null, size: plan.size })) { app.cloudPending = { text }; review = !auto; }
      else if ((changed = await applySync(plan, 'From your list'))) await db.setKv('cloudBase', text);
      await cloudSend(setup, state);
      state.ok = Date.now();
      state.error = '';
      if (!auto && !changed && !review) {
        toast(state.clash ? 'Your saved progress needs a choice: see Cloud sync in Settings.'
          : app.cloudPending ? 'A list update is waiting for you to review it.' : 'In step with your list. Progress saved.', 5000);
      }
    } catch (e) {
      state.error = errorWords(e);
      state.errorAt = Date.now();
      if (!auto) toast(`Cloud sync: ${state.error}`, 8000);
    }
    await db.setKv('cloudState', state);
  } finally { app.cloudBusy = false; }
  if (review) await reviewCloud();
  else if (changed || app.cloudPending || state.clash || !auto) {
    if (['sets', 'today', 'settings'].includes(routeKey())) route(); // pages with no typing in progress
  }
}

/**
 * Send the progress (a backup) if it changed since it was last sent. state: cloudState(), updated in place. Never
 * writes over a version this device hasn't seen: if the saved file is another device's (or an earlier install's),
 * state.clash is set and nothing more is sent until the user chooses (Settings).
 */
async function cloudSend(setup, state) {
  if (state.clash) return;
  const dump = await db.dump();
  const mark = await digest(makeBackup(dump, 0)); // the same records give the same mark (the date is fixed)
  if (mark === state.mark) return;
  const text = makeBackup(dump);
  const ours = [state.mark, state.trying].filter((x) => typeof x === 'string' && x); // what this device saved, or tried to
  state.trying = mark;
  let r = await writeProgress(setup, text, typeof state.sha === 'string' ? state.sha : '', app.cloudFetch);
  if (r.clash) {
    const there = await readProgress(setup, app.cloudFetch);
    if (!there) r = await writeProgress(setup, text, '', app.cloudFetch); // the file was deleted: start it again
    else {
      const was = await markOf(there.text);
      if (was === mark) r = { sha: there.sha }; // already there (a reply that got lost)
      else if (was && ours.includes(was)) r = await writeProgress(setup, text, there.sha, app.cloudFetch); // this device's own
      else { state.clash = { sha: there.sha, ...progressSummary(there.text) }; return; }
    }
    if (r.clash) throw new Error(`${PROGRESS} changed on GitHub while saving; it will be tried again.`);
  }
  state.sha = r.sha;
  state.mark = mark;
  state.sent = Date.now();
  delete state.trying;
}

/** Progress only, after practice: quiet; a failure is noted in Settings. */
async function cloudSendSoon() {
  app.cloudTimer = null;
  if (app.cloudBusy) { cloudAfterAnswer(); return; } // a sync is under way: try again later
  app.cloudBusy = true;
  try {
    const setup = await cloudSetup();
    if (!setup || navigator.onLine === false) return;
    const state = await cloudState();
    try { await cloudSend(setup, state); state.error = ''; } catch (e) { state.error = errorWords(e); state.errorAt = Date.now(); }
    await db.setKv('cloudState', state);
  } finally { app.cloudBusy = false; }
}

/** After an answer is saved: send progress once answering has paused. */
function cloudAfterAnswer() {
  clearTimeout(app.cloudTimer);
  app.cloudTimer = setTimeout(cloudSendSoon, CLOUD_AFTER_ANSWER);
}

/** The waiting list update: worked out again against the cards as they are now, then the usual confirm. */
async function reviewCloud() {
  const pend = app.cloudPending;
  if (!pend) return;
  const plan = await syncPlan(pend.text, await cloudBase());
  if (plan.error || plan.inStep) {
    app.cloudPending = null;
    if (plan.inStep) await db.setKv('cloudBase', pend.text);
    toast(plan.error || 'Already in step with your list.', 4000);
    route();
    return;
  }
  if (!confirm(syncSay(plan, MASTER))) return;
  if (await applySync(plan, 'Synced')) { app.cloudPending = null; await db.setKv('cloudBase', pend.text); route(); }
}

/**
 * Replace this device's cards, practice states and answers with the progress saved in the repository (after a
 * confirm). Settings here stay. Used on a new or emptied device, or to settle a clash. true if it was done.
 */
async function cloudUseSaved() {
  let done = false;
  await cloudLocked(async () => {
    const setup = await cloudSetup();
    if (!setup) return;
    const s = await cloudState();
    let there, read;
    try {
      there = await readProgress(setup, app.cloudFetch);
      if (there) read = readBackup(there.text);
    } catch (e) { toast(`Cloud sync: ${errorWords(e)}`, 8000); return; }
    if (!there) {
      delete s.clash;
      await db.setKv('cloudState', s);
      toast(`There is no ${PROGRESS} in your repository now.`, 5000);
      return;
    }
    const info = progressSummary(there.text);
    const [cards, states, log] = await Promise.all([db.all('cards'), db.all('states'), db.all('log')]);
    const mine = cards.length || log.length
      ? `\n\nEverything here (${plural(cards.length, 'word')}, ${plural(log.length, 'answer')}) is replaced by it. To keep a copy, cancel and use Back up now first.`
      : '';
    if (!confirm(`Bring the progress saved in your repository ${when(info.at)} onto this device: ${plural(info.words, 'word')}, ${plural(info.answers, 'answer')}?${mine}`)) return;
    const ops = [
      ...cards.map((r) => ({ store: 'cards', del: r.id })), ...states.map((r) => ({ store: 'states', del: r.id })), ...log.map((r) => ({ store: 'log', del: r.id })),
      ...['cards', 'states', 'log'].flatMap((n) => read.stores[n].map((r) => ({ store: n, put: r }))),
    ];
    if (!(await write(ops, 'Couldn’t bring it over'))) return;
    s.sha = there.sha;
    s.mark = await digest(makeBackup(await db.dump(), 0));
    delete s.clash;
    delete s.trying;
    await db.setKv('cloudState', s);
    await db.batch([{ store: 'kv', del: 'cloudBase' }]); // the list is compared afresh: changes to words here wait for a tap
    toast(`Brought over: ${plural(read.stores.cards.length, 'word')}, ${plural(read.stores.log.length, 'answer')}.`
      + (read.skipped ? ` ${plural(read.skipped, 'record')} in the file couldn’t be read or were over the limit, and were left out.` : ''), read.skipped ? 10000 : 5000);
    done = true;
  });
  return done;
}

/** Settle a clash the other way: this device's progress is saved over the copy in the repository (after a confirm). */
async function cloudKeepMine() {
  await cloudLocked(async () => {
    const setup = await cloudSetup();
    const s = await cloudState();
    if (!setup || !s.clash) return;
    const [cards, log] = await Promise.all([db.all('cards'), db.all('log')]);
    if (!confirm(`Save this device’s progress (${plural(cards.length, 'word')}, ${plural(log.length, 'answer')}) over the copy saved in your repository ${when(s.clash.at)} (${plural(s.clash.words || 0, 'word')}, ${plural(s.clash.answers || 0, 'answer')})? GitHub keeps the older copy in the repository’s history.`)) return;
    s.sha = typeof s.clash.sha === 'string' ? s.clash.sha : '';
    s.mark = '';
    delete s.clash;
    try { await cloudSend(setup, s); s.error = ''; toast(s.clash ? 'It changed again meanwhile: choose again.' : 'Progress saved.', 5000); } catch (e) {
      s.error = errorWords(e); s.errorAt = Date.now(); toast(`Cloud sync: ${s.error}`, 8000);
    }
    await db.setKv('cloudState', s);
  });
  route();
}

/** Settings: connect (repository + key), or the state of sync with Sync now / Disconnect. */
async function cloudCard() {
  const setup = await cloudSetup();
  const head = h('h2', { text: 'Cloud sync' });
  if (!setup) {
    const repo = h('input', { type: 'text', id: 'c-repo', placeholder: 'owner/repository', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    const key = h('input', { type: 'password', id: 'c-key', placeholder: 'github_pat_…', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    const go = h('button', { type: 'button', class: 'primary', onclick: () => cloudConnect(go, repo, key) }, 'Connect');
    return h('div', { class: 'card form' }, head,
      h('p', { class: 'hint', text: `Optional. Keep your word list (${MASTER}) and your progress in a private GitHub repository you own. ${APP} then reads the list when it opens and applies what changed in it by itself (deletes and big changes wait for you), and saves your progress there (${PROGRESS}, a full backup).` }),
      h('label', { class: 'field' }, h('span', { text: 'Repository' }), repo),
      h('label', { class: 'field' }, h('span', { text: 'Access key: a fine-grained key made for this one repository only, with Contents read and write' }), key),
      go,
      h('p', { class: 'hint', text: `The key stays on this device: it is never put in a backup, and ${APP} sends it only to GitHub (api.github.com).` }));
  }
  const s = await cloudState();
  const status = s.error && (!s.ok || s.errorAt > s.ok) ? `Last try ${when(s.errorAt)}: ${s.error}`
    : s.ok ? `Last sync: ${when(s.ok)}.${s.sent ? ` Progress saved ${when(s.sent)}.` : ''}` : 'Not synced yet.';
  const sync = h('button', { type: 'button', onclick: async () => { sync.disabled = true; await cloudSync(false); sync.disabled = false; } }, 'Sync now');
  const clash = s.clash ? [
    h('p', { class: 'hint', text: `Your repository holds progress saved ${when(s.clash.at)} (${plural(s.clash.words || 0, 'word')}, ${plural(s.clash.answers || 0, 'answer')}) by another device or an earlier install. This device’s progress isn’t saved there until you choose which to keep.` }),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'primary', onclick: async () => { if (await cloudUseSaved()) { route(); await cloudSync(false); } } }, 'Use the saved progress here'),
      h('button', { type: 'button', onclick: cloudKeepMine }, 'Keep this device’s')),
  ] : null;
  return h('div', { class: 'card' }, head,
    h('p', { class: 'muted', text: `Connected to ${setup.repo}.` }),
    h('p', { class: 'hint', text: status }),
    clash,
    app.cloudPending ? h('p', { class: 'hint', text: 'A list update is waiting for you to look at it first (it deletes words, changes many, or is the first since connecting).' }) : null,
    h('div', { class: 'row' },
      app.cloudPending ? h('button', { type: 'button', class: 'primary', onclick: reviewCloud }, 'Review the list update') : null,
      sync,
      h('button', { type: 'button', onclick: cloudDisconnect }, 'Disconnect')),
    h('p', { class: 'hint', text: `Syncs when ${APP} opens or comes back (at most every 5 minutes), and saves progress when you put it away or a few minutes after you practise.` }));
}

/** Check the repository and key against GitHub (reading the list), then save them and sync. */
async function cloudConnect(btn, repoInput, keyInput) {
  const repo = repoName(repoInput.value), key = keyOf(keyInput.value);
  if (!repo) { toast('Repository: owner/name, like my-name/my-words.', 6000); return; }
  if (!key) { toast('Access key: a fine-grained key, starting github_pat_. Classic keys (ghp_…) aren’t accepted.', 8000); return; }
  if (app.cloudBusy) { toast('Cloud sync is busy: try again in a moment.', 4000); return; }
  btn.disabled = true;
  let there = null;
  try {
    await readMaster({ repo, key }, app.cloudFetch);
    there = await readProgress({ repo, key }, app.cloudFetch);
  } catch (e) {
    toast(errorWords(e), 8000);
    btn.disabled = false;
    return;
  }
  await db.batch([{ store: 'kv', del: 'cloudBase' }]);
  await db.setKv('cloud', { repo, key });
  await db.setKv('cloudState', {});
  keyInput.value = '';
  toast(`Connected to ${repo}.`, 3000);
  // nothing practised here yet (a new or emptied device): offer the saved progress before the list comes in
  // (no states = nothing scheduled here: Flashcards sorts alone don't count, as they never touch the schedule)
  if (there && !(await db.all('states')).length) await cloudUseSaved();
  await cloudSync(false);
  route();
}

async function cloudDisconnect() {
  if (!confirm(`Stop cloud sync on this device? The key is removed from ${APP}; your repository and everything here stay as they are. (To cancel the key itself, delete it on GitHub.)`)) return;
  if (!(await cloudLocked(() => db.batch(['cloud', 'cloudState', 'cloudBase'].map((k) => ({ store: 'kv', del: k })))))) return;
  app.cloudPending = null;
  toast('Cloud sync is off on this device.', 4000);
  route();
}

const CUT_NOTE = 'The file has more than 20,000 rows; only the first 20,000 were read.';

/** Text from a file, safe to show in a message: no direction marks or invisible characters, at most max characters. */
function shortText(s, max = 40) {
  const t = cleanWord(String(s ?? ''));
  return t.length > max ? wellFormed(t.slice(0, max - 1)) + '…' : t;
}

/** Up to 8 words for a message: a, b, c, and 5 more. */
function nameList(words) {
  return words.slice(0, 8).map((w) => shortText(w)).join(', ') + (words.length > 8 ? `, and ${words.length - 8} more` : '');
}

/** One transaction of writes; on failure says so (nothing was changed: the transaction is all or nothing). */
async function write(ops, what) {
  try {
    await db.batch(ops);
    return true;
  } catch (e) {
    toast(`${what}: ${(e && e.message) || e}. Nothing was changed.`, 8000);
    return false;
  }
}

/** The lists that words already here joined on import, for a message: “A”, “B” and 2 more. */
function joinedNames(existing, tagged) {
  const before = new Map(existing.map((c) => [c.id, c.tags || []]));
  const names = [...new Set(tagged.flatMap((c) => c.tags.filter((t) => !(before.get(c.id) || []).includes(t))))];
  const q = names.slice(0, 3).map((t) => `“${t}”`);
  if (names.length > 3) return `${q.join(', ')} and ${names.length - 3} more`;
  return q.length > 1 ? `${q.slice(0, -1).join(', ')} and ${q.at(-1)}` : (q[0] || '');
}

async function exportCsv(btn, cards) {
  btn.disabled = true;
  try {
    const how = await shareOrDownload(`${APP}-${stamp()}.csv`, toCsv(cards), 'text/csv');
    if (how !== 'cancelled') toast('Cards exported. (A backup, in Settings, also keeps your practice history.)', 6000);
  } finally { btn.disabled = false; }
}

// ---------- one card ----------
const KIND_WORDS = { spell: 'Writing', mean: 'Meaning' };

async function renderCard(id) {
  const isNew = !id || id === 'new';
  const c = isNew ? null : await db.get('cards', id);
  if (!isNew && !c) { setView(h('h1', { text: 'Card not found' }), h('a', { class: 'btn', href: '#cards' }, 'Back to Cards')); return; }
  const field = (label, el) => h('label', { class: 'field' }, h('span', { text: label }), el);
  const vi = h('input', { type: 'text', id: 'f-vi', lang: 'vi', maxlength: MAX_WORD, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'data-autofocus': isNew });
  const en = h('input', { type: 'text', id: 'f-en', maxlength: MAX_MEANING, autocomplete: 'off' });
  const note = h('textarea', { id: 'f-note', maxlength: MAX_TEXT, rows: 3, lang: 'vi' });
  const ex = h('textarea', { id: 'f-ex', maxlength: MAX_EXAMPLE, rows: 2, lang: 'vi' });
  const exEn = h('input', { type: 'text', id: 'f-ex-en', maxlength: MAX_EXAMPLE, autocomplete: 'off' });
  const tags = h('input', { type: 'text', id: 'f-tags', autocomplete: 'off', autocapitalize: 'off' });
  vi.value = c ? c.vi : '';
  en.value = c ? c.en : '';
  note.value = c ? c.note : '';
  ex.value = c ? c.ex || '' : '';
  exEn.value = c ? c.exEn || '' : '';
  tags.value = c ? c.tags.join(', ') : '';

  const save = async (e) => {
    e.preventDefault();
    const all = await db.all('cards');
    const rec = sanitizeCard({
      id: c ? c.id : newId(), vi: vi.value, en: en.value, note: note.value, ex: ex.value, exEn: exEn.value, tags: tags.value,
      added: c ? c.added : Date.now(), order: c ? c.order : maxOrder(all) + 1, source: c ? c.source : 'typed',
    });
    if (!rec) { toast('Type the Vietnamese first.'); vi.focus(); return; }
    if (all.some((o) => o.id !== rec.id && clean(o.vi) === clean(rec.vi)) && !confirm(`There's already a card for “${rec.vi}”. Save this one too?`)) return;
    await db.put('cards', rec);
    requestPersist();
    if (isNew) { // stay here for the next word
      toast(`Added “${rec.vi}”.`, 2500);
      vi.value = ''; en.value = ''; note.value = ''; ex.value = ''; exEn.value = '';
      vi.focus();
    } else { toast('Saved.', 2000); location.hash = app.backTo.hash; }
  };

  let status = null;
  if (c) {
    const states = (await db.all('states')).filter((s) => s.card === c.id);
    const now = Date.now();
    status = h('div', { class: 'card' }, h('h2', { text: 'Practice' }), states.length
      ? h('ul', { class: 'plain' }, states.map((s) => h('li', { text: `${KIND_WORDS[s.kind]}: ${s.due <= now ? 'due now' : 'next in ' + spanWords(s.due - now)} · answered ${s.reps}× · forgotten ${s.lapses}×` })))
      : h('p', { class: 'muted', text: 'Not practised yet.' }));
  }

  setView(
    h('div', { class: 'top' }, h('h1', { text: isNew ? 'Add a word' : 'Edit card' }), h('a', { href: app.backTo.hash, text: app.backTo.name })),
    h('form', { class: 'card form', onsubmit: save },
      field('Vietnamese (alternatives split by /)', vi),
      field('Meaning', en),
      field('Note (shown after you answer)', note),
      field('Example sentence (uses the word: a hint while you practise)', ex),
      field('The sentence in English', exEn),
      field('Tags (split by commas)', tags),
      h('div', { class: 'row' },
        h('button', { type: 'submit', class: 'primary' }, isNew ? 'Add' : 'Save'),
        currentVoice() ? h('button', { type: 'button', onclick: () => say(vi.value) }, '🔊 Hear it') : null,
        c ? h('button', { type: 'button', class: 'danger', onclick: () => deleteCard(c) }, 'Delete') : null)),
    status,
  );
}

async function deleteCard(c) {
  if (!confirm(`Delete “${c.vi}” and its practice history? This can't be undone (a backup made earlier still has it).`)) return;
  await db.batch([{ store: 'cards', del: c.id }, ...KINDS.map((k) => ({ store: 'states', del: `${c.id}:${k}` }))]);
  toast(`Deleted “${c.vi}”.`);
  location.hash = app.backTo.hash;
}

// ---------- Settings ----------
async function lastBackupWords() {
  const b = await db.getKv('lastBackup', null);
  if (!b || !Number.isFinite(b.at)) return 'No backup made on this device yet.';
  const days = Math.max(0, Math.round((new Date().setHours(0, 0, 0, 0) - new Date(b.at).setHours(0, 0, 0, 0)) / 86400000));
  const ago = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  return `Last backup: ${new Date(b.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} · ${ago}`;
}

async function backUp(btn) {
  btn.disabled = true;
  try {
    const name = `${APP}-backup-${stamp()}.json`;
    const how = await shareOrDownload(name, makeBackup(await db.dump()), 'application/json');
    if (how === 'cancelled') return; // closing the share menu saves nothing, so it isn't counted
    await db.setKv('lastBackup', { at: Date.now() });
    toast(how === 'shared' ? 'Backup made. Check it arrived where you sent it.' : `Backup downloaded (${name}). Keep a copy off this device.`);
    route();
  } finally { btn.disabled = false; }
}

function voiceWords(v) {
  return v ? `Voice: ${voiceLabel(v)} (on this device). Hear nothing on an iPhone? Turn Silent Mode off: it mutes the voice.`
    : `No Vietnamese voice on this device, so words aren’t said aloud. On an iPhone: Settings → Accessibility → Spoken Content → Voices → Vietnamese, then reopen ${APP}. (Online voices are never used: they would send each word to another company.)`;
}

// A voice's name for the picker: iPhones can give a voice and its Enhanced download the same name, so the quality is added.
const QUALITY = ['', 'Enhanced', 'Premium'];
function voiceLabel(v) {
  const q = QUALITY[voiceQuality(v)];
  const name = v.name || v.voiceURI || 'Unnamed voice';
  return [q && !name.toLowerCase().includes(q.toLowerCase()) ? `${name} (${q})` : name, v.lang].filter(Boolean).join(' · ');
}

// The Sound card's voice picker: every on-device Vietnamese voice this device offers, filled again when the list changes.
function voicePicker(voiceLine) {
  const pick = h('select', { id: 's-voice' });
  const count = h('p', { class: 'hint' });
  const fill = (v) => {
    const { onDevice, online } = voicesOffered();
    const want = app.settings.voice;
    const missing = want && !onDevice.some((x) => x.voiceURI === want);
    pick.replaceChildren(...present(
      h('option', { value: '', selected: !want }, 'Automatic (the best on offer)'),
      ...onDevice.map((x) => h('option', { value: x.voiceURI, selected: x.voiceURI === want }, voiceLabel(x))),
      missing ? h('option', { value: want, selected: true }, 'The voice picked earlier isn’t here: using the best on offer') : null));
    pick.disabled = !onDevice.length;
    voiceLine.textContent = voiceWords(v);
    count.textContent = `This device offers ${APP} ${onDevice.length} Vietnamese voice${onDevice.length === 1 ? '' : 's'}.`
      + ' On an iPhone, voices you download (Siri, Enhanced) show here only if iOS lets web apps use them.'
      + (online.length ? ` ${online.length} online voice${online.length === 1 ? ' is' : 's are'} left out: ${online.length === 1 ? 'it' : 'they'} would send each word to another company.` : '');
  };
  pick.addEventListener('change', async () => {
    app.settings.voice = pick.value;
    app.settings = sanitizeSettings(app.settings);
    setVoiceChoice(app.settings.voice);
    say('Xin chào'); // inside the change, so an iPhone lets it speak
    await saveSettings();
    toast('Saved.', 1500);
  });
  watchVoices(fill, 'settings'); // keyed: drawing Settings again replaces this listener
  fill(currentVoice());
  return [h('label', { class: 'check between', for: 's-voice' }, 'Voice', pick), count];
}

async function renderSettings() {
  let persisted = null;
  try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch { persisted = null; }

  const toggle = (key, label) => {
    const box = h('input', { type: 'checkbox', id: 's-' + key, checked: app.settings[key] });
    box.addEventListener('change', async () => {
      app.settings[key] = box.checked;
      app.settings = sanitizeSettings(app.settings); // keeps at least one kind of practice on
      await saveSettings();
      toast('Saved.', 1500);
      route();
    });
    return h('label', { class: 'check', for: 's-' + key }, box, label);
  };
  const perDay = h('select', { id: 's-new' }, [0, 5, 10, 15, 20, 30, 50].map((n) => h('option', { value: n, selected: n === app.settings.newPerDay }, String(n))));
  perDay.addEventListener('change', async () => { app.settings.newPerDay = Number(perDay.value); app.settings = sanitizeSettings(app.settings); await saveSettings(); toast('Saved.', 1500); });

  const theme = h('select', { id: 's-theme' }, Object.keys(THEMES).map((k) => h('option', { value: k, selected: k === app.settings.theme }, THEMES[k])));
  theme.addEventListener('change', async () => { app.settings.theme = theme.value; app.settings = sanitizeSettings(app.settings); applyTheme(); await saveSettings(); toast('Saved.', 1500); });

  const voiceLine = h('p', { class: 'hint', text: voiceWords(currentVoice()) });
  const [voiceRow, voiceCount] = voicePicker(voiceLine);

  const restore = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Restore from a backup file' });
  restore.addEventListener('change', async () => {
    const f = restore.files && restore.files[0];
    restore.value = ''; // so picking the same file again (after a cancel) still works
    if (!f) return;
    if (f.size > 100 * 1024 * 1024) { toast(`That file is too large for a ${APP} backup.`); return; }
    try {
      const { stores, count, skipped } = readBackup(await f.text());
      if (!confirm(`Restore ${count} record${count === 1 ? '' : 's'} from this backup? Records already here with the same id are replaced; nothing else is deleted.`)) return;
      await db.load(stores);
      await loadSettings();
      toast(`Restored ${count}` + (skipped ? `, skipped ${skipped} that couldn't be read` : '') + '.');
      route();
    } catch (e) { toast(e.message, 8000); }
  });

  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Settings' }), h('span', { text: `${APP} ${VERSION}` })),
    h('div', { class: 'card' },
      h('h2', { text: 'Practice' }),
      h('label', { class: 'check between', for: 's-new' }, 'New words a day', perDay),
      toggle('spell', 'Writing: see the meaning, type the Vietnamese'),
      toggle('pickFirst', 'New words: pick the spelling first (from look-alikes), type it when it comes back'),
      toggle('mean', 'Meaning: see the Vietnamese, recall the meaning')),
    h('div', { class: 'card' },
      h('h2', { text: 'Sound' }),
      toggle('sayPrompt', 'Say each word when it comes up (dictation)'),
      toggle('sayAnswer', 'Say the answer after you check'),
      voiceRow,
      voiceLine,
      voiceCount,
      h('button', { type: 'button', onclick: () => { if (!say('Xin chào')) toast('No Vietnamese voice on this device yet.'); } }, '🔊 Test the voice')),
    h('div', { class: 'card' },
      h('h2', { text: 'Display' }),
      h('label', { class: 'check between', for: 's-theme' }, 'Light or dark', theme)),
    h('div', { class: 'card' },
      h('h2', { text: 'Backup' }),
      h('p', { class: 'muted', text: await lastBackupWords() }),
      h('div', { class: 'row' },
        h('button', { type: 'button', onclick: (e) => backUp(e.currentTarget) }, 'Back up now'),
        h('label', { class: 'btn file' }, 'Restore…', restore)),
      h('p', { class: 'hint', text: `Your cards and practice history live in this browser (and in your repository, if cloud sync is on). A backup holds all of it; save the file somewhere off this device. Deleting ${APP} from the Home Screen can delete its data, and a new Home Screen copy starts empty: back up first, then restore into the new copy.` }),
      persisted === null ? null : h('p', { class: 'hint', text: persisted ? 'Storage: kept (the browser won’t clear it to free space).' : 'Storage: the browser may clear it if the device runs short of space.' })),
    await cloudCard(),
    h('p', { class: 'hint', text: `${APP} ${VERSION} · no account, no server of its own, no tracking · scheduling by FSRS (ts-fsrs, MIT)` }),
  );
}

/** Ask the browser to keep this app's storage (once there is something worth keeping). */
function requestPersist() {
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

// ---------- service worker: offline use and updates ----------
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (TEST) { // test mode always runs the files on disk, never a cached copy
    navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
    return;
  }
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const offer = (w) => {
      if (!w) return;
      toast(`An update is ready. It installs the next time you open ${APP}.`, 6000);
      // switch over when the app is put away, so nothing on screen is interrupted
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && !app.busy) w.postMessage('skipWaiting'); }, { once: true });
    };
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    });
  }).catch(() => {});
  // Reload for an update only: the very first install also changes the controller, and needs no reload.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded && !app.busy) { reloaded = true; location.reload(); } });
}

// ---------- iPhone layout ----------
// The page is an app shell: only #view scrolls and the tab bar sits below it in normal layout (app.css), so iOS 26's
// bug that draws position: fixed bars mid-screen has nothing to move. The window itself should never scroll; iOS can
// still leave it scrolled after the keyboard closes, so put it back then (not while pinch-zoomed: that's on purpose).
function keepShellInPlace() {
  const vv = window.visualViewport;
  const fix = () => {
    if (vv && Math.abs(vv.scale - 1) > 0.01) return;
    if (window.scrollY !== 0 || (vv && vv.offsetTop > 0.5)) window.scrollTo(0, 0);
  };
  document.addEventListener('focusout', () => setTimeout(fix, 150));
  if (vv) vv.addEventListener('resize', () => setTimeout(fix, 150));
}

// ---------- start ----------
async function main() {
  if (window.top !== window.self) { // another site has put the app in a frame: don't run there
    setView(h('h1', { text: APP }), h('p', {}, h('a', { href: location.href, target: '_top', rel: 'noopener', text: `Open ${APP} in its own tab` })));
    return;
  }
  await loadSettings();
  watchVoices();
  keepShellInPlace();
  window.addEventListener('hashchange', route);
  view().addEventListener('scroll', () => { const m = app.listOnScreen; if (m && app.listUl.isConnected) m.y = view().scrollTop; }, { passive: true });
  document.addEventListener('keydown', onKey);
  registerSW();
  await route();
  if (TEST) globalThis.__app = { app, db, VERSION }; // only in test mode, for scripted checks
  // cloud sync, if it's on: now, when the app comes back or comes online (at most every 5 minutes), and progress
  // that is waiting goes up when the app is put away (best effort: the phone may stop it)
  const again = () => { if (Date.now() - app.cloudLast > CLOUD_EVERY) cloudSync(true); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') app.away++; }); // answer times
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') again();
    else if (app.cloudTimer) { clearTimeout(app.cloudTimer); cloudSendSoon(); }
  });
  window.addEventListener('online', again);
  cloudSync(true);
}

main().catch((e) => {
  // usually storage: private browsing, or storage switched off for this site
  setView(h('h1', { text: `${APP} can’t open` }),
    h('p', { text: `${APP} keeps its data in this browser's storage, and that storage isn't available right now. Private Browsing turns it off; so can a full disk.` }),
    h('p', { class: 'muted', text: String((e && e.message) || e) }));
});
