// app.js: screens and wiring. Routes: #today (counts, start), #review (practice), #cards (list, search, import,
// export), #card/<id> (add or edit one), #settings. All text is set with textContent (never innerHTML).

import { APP, VERSION } from './config.js';
import { h, view, setView, toast, stamp, shareOrDownload } from './ui.js';
import { db } from './db.js';
import {
  makeBackup, readBackup, sanitizeSettings, sanitizeCard, SETTING_DEFAULTS, KINDS, MAX_WORD, MAX_MEANING, MAX_TEXT, newId,
} from './io.js';
import { check, clean, plain, codeLabel } from './viet.js';
import { AGAIN, HARD, GOOD, EASY, rate, preview, spanWords, buildSession, requeue, freshState, nextDue, slips } from './srs.js';
import { cardsFromCsv, planImport, toCsv } from './csv.js';
import { SAMPLE, SAMPLE_TAG } from './sample.js';
import { watchVoices, currentVoice, say } from './speak.js';

// Test mode (?test=1) only on this computer, never on the live site: no service worker (so the files on disk always
// run), a handle for scripted checks, and a button that makes every practised card due now.
const TEST = new URLSearchParams(location.search).has('test') && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const app = {
  settings: { ...SETTING_DEFAULTS },
  busy: false, // true while something must not be interrupted by an update's reload
  lastRoute: null,
  pending: null, // today's session, worked out when Today is drawn, so Start can say the first word inside the tap
  session: null, // the practice under way
  cardQuery: '',
};

async function loadSettings() { app.settings = sanitizeSettings(await db.getKv('settings', null)); }
async function saveSettings() { await db.setKv('settings', app.settings); }

async function loadAll() {
  const [cards, states, log] = await Promise.all([db.all('cards'), db.all('states'), db.all('log')]);
  return { cards, states, log };
}

const byOrder = (a, b) => a.order - b.order || a.added - b.added;
const maxOrder = (cards) => cards.reduce((m, c) => Math.max(m, c.order), 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- routes ----------
const routes = { today: renderToday, review: renderReview, cards: renderCards, card: renderCard, settings: renderSettings };
const TAB_OF = { review: 'today', card: 'cards' };

function markTab(name) {
  const tab = TAB_OF[name] || name;
  document.querySelectorAll('#tabs a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

/** After a page is drawn: a new page starts at the top; focus its main field if it has one, else the page. */
function settle() {
  if (location.hash !== app.lastRoute) view().scrollTop = 0;
  app.lastRoute = location.hash;
  const want = view().querySelector('[data-autofocus]:not([hidden])');
  (want || view()).focus({ preventScroll: true });
}

async function route() {
  const [name, arg] = (location.hash.slice(1) || 'today').split('/');
  const key = Object.hasOwn(routes, name) ? name : 'today';
  if (key !== 'review') app.session = null; // leaving practice ends it; Today works out what's left
  markTab(key);
  try {
    await routes[key](arg ? decodeURIComponent(arg) : undefined);
  } catch (e) {
    setView(h('h1', { text: 'Something went wrong' }), h('p', { class: 'muted', text: String((e && e.message) || e) }));
  }
  settle();
}

// ---------- Today ----------
async function renderToday() {
  const now = Date.now();
  const data = await loadAll();
  const s = buildSession({ ...data, settings: app.settings, now });
  app.pending = s;
  const stat = (n, label) => h('div', { class: 'stat' }, h('b', { text: String(n) }), h('span', { text: label }));

  let main;
  if (!data.cards.length) {
    main = h('div', { class: 'card' },
      h('h2', { text: 'No cards yet' }),
      h('p', { text: 'Add your own words on the Cards tab, one at a time or from a spreadsheet file, or start with 30 common words.' }),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'primary', onclick: (e) => loadSample(e.currentTarget) }, 'Load 30 sample words'),
        h('a', { class: 'btn', href: '#cards' }, 'Go to Cards')));
  } else {
    let rest = null;
    if (!s.items.length) {
      const next = nextDue(data.states, app.settings);
      const when = next === null ? '' : next - now < 20 * 3600000 ? 'in ' + spanWords(next - now)
        : new Date(next).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
      rest = h('p', { class: 'muted', text: next === null ? 'Nothing to practise.' : `All done for now. Next card ${when}.` });
    }
    main = h('div', { class: 'card' },
      h('div', { class: 'stats' }, stat(s.due, 'due'), stat(s.newCards, 'new'), stat(s.doneToday, 'answered today')),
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
function newSession(s) { return { items: s.items.slice(), answered: 0, right: 0, seen: new Set(), current: null, phase: 'ask', typed: '', mistakes: [], ui: null }; }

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
  if (!app.session) {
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
  r.ui = {
    left: h('span', {}),
    label: h('p', { class: 'kind' }),
    prompt: h('div', { class: 'prompt' }),
    input,
    feedback: h('div', { class: 'feedback', 'aria-live': 'polite' }),
    buttons: h('div', { class: 'answers' }),
  };
  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Practice' }), r.ui.left),
    h('div', { class: 'card review' }, r.ui.label, r.ui.prompt, r.ui.input, r.ui.feedback, r.ui.buttons),
    h('p', { class: 'hint' }, h('a', { href: '#today', text: 'Stop for now' }), ' · answers are saved as you go'),
  );
  show(r.items[0]);
}

const hearBtn = (text) => (currentVoice() ? h('button', { type: 'button', class: 'small', 'aria-label': 'Hear it', onclick: () => say(text) }, '🔊 Hear it') : null);

function sayPrompt(item) {
  if (item && app.settings.sayPrompt) say(item.card.vi);
}

function show(item) {
  const r = app.session, ui = r.ui;
  r.current = item;
  r.phase = 'ask';
  r.typed = '';
  r.mistakes = [];
  ui.left.textContent = `${r.items.length} left`;
  ui.feedback.replaceChildren();
  const tags = item.card.tags.length ? h('small', { class: 'muted', text: item.card.tags.join(' · ') }) : null;
  if (item.kind === 'spell') {
    ui.label.textContent = 'Write it in Vietnamese';
    ui.prompt.replaceChildren(h('p', { class: 'en', text: item.card.en || '(no meaning on this card: listen)' }), h('div', { class: 'row' }, hearBtn(item.card.vi), tags));
    ui.input.hidden = false;
    ui.input.value = '';
    ui.input.placeholder = 'Type the Vietnamese';
    ui.buttons.replaceChildren(
      h('button', { type: 'button', class: 'primary', onclick: () => doCheck() }, 'Check'),
      h('button', { type: 'button', onclick: () => dontKnow() }, 'Don’t know'));
    ui.input.focus({ preventScroll: true });
  } else {
    ui.label.textContent = 'What does it mean?';
    ui.prompt.replaceChildren(h('p', { class: 'vi', lang: 'vi', text: item.card.vi }), h('div', { class: 'row' }, hearBtn(item.card.vi), tags));
    ui.input.hidden = true;
    ui.buttons.replaceChildren(h('button', { type: 'button', class: 'primary', onclick: () => reveal() }, 'Show the meaning'));
  }
}

/** Enter in the answer box does the main thing for the moment. */
function primary() {
  const r = app.session;
  if (!r || !r.current) return;
  if (r.phase === 'ask') { if (r.current.kind === 'spell') doCheck(); else reveal(); }
  else if (r.phase === 'right') answer(GOOD, []);
  else if (r.phase === 'wrong') retype();
}

const answerLine = (card) => h('div', { class: 'answer' },
  h('p', { class: 'vi', lang: 'vi', text: card.vi }),
  card.note ? h('p', { class: 'muted', lang: 'vi', text: card.note }) : null);

function ratingBtn(rating, label, ms, cls) {
  return h('button', { type: 'button', class: cls || null, onclick: () => answer(rating, rating === AGAIN ? app.session.mistakes : []) },
    h('span', { text: label }), h('small', { text: spanWords(ms) }));
}

const previewNow = (item) => { const now = Date.now(); return preview(item.state || freshState(item.card.id, item.kind, now), now); };

function doCheck() {
  const r = app.session, card = r.current.card, ui = r.ui;
  const typed = ui.input.value;
  if (!typed.trim()) { dontKnow(); return; }
  const res = check(card.vi, typed);
  r.typed = typed;
  if (app.settings.sayAnswer) say(card.vi);
  const p = previewNow(r.current);
  if (res.ok) {
    r.phase = 'right';
    ui.feedback.replaceChildren(
      h('p', { class: 'ok', text: '✓ Right' + (res.also ? ` (the card spells it ${res.also})` : '') }),
      answerLine(card));
    ui.buttons.replaceChildren(ratingBtn(HARD, 'Hard', p[HARD]), ratingBtn(GOOD, 'Good', p[GOOD], 'primary'), ratingBtn(EASY, 'Easy', p[EASY]));
  } else {
    r.phase = 'wrong';
    r.mistakes = res.mistakes.map((m) => m.code);
    const compare = h('p', { class: 'compare vi', lang: 'vi' });
    res.perSyllable.forEach((s, i) => {
      if (i) compare.append(' ');
      compare.append(h('span', { class: s.ok ? 's-ok' : 's-bad', text: s.expected }));
    });
    ui.feedback.replaceChildren(
      h('p', { class: 'bad', text: '✗ Not quite' }),
      res.perSyllable.length ? compare : answerLine(card),
      h('p', { class: 'muted' }, 'You wrote: ', h('span', { class: 'typed', lang: 'vi', text: typed })),
      res.mistakes.length ? h('ul', { class: 'mistakes' }, res.mistakes.map((m) => h('li', { lang: 'vi', text: m.text }))) : null,
      card.note ? h('p', { class: 'muted', lang: 'vi', text: card.note }) : null);
    ui.input.value = '';
    ui.input.placeholder = 'Type it once, correctly';
    ui.buttons.replaceChildren(ratingBtn(AGAIN, 'Again', p[AGAIN], 'primary'), h('button', { type: 'button', onclick: () => answer(GOOD, []) }, 'I was right'));
  }
}

function dontKnow() {
  const r = app.session, card = r.current.card, ui = r.ui;
  r.phase = 'wrong';
  r.mistakes = [];
  r.typed = '';
  if (app.settings.sayAnswer) say(card.vi);
  const p = previewNow(r.current);
  ui.feedback.replaceChildren(answerLine(card), h('p', { class: 'hint', text: 'Type it once to fix it in your hands, then press Enter.' }));
  ui.input.value = '';
  ui.input.placeholder = 'Type it once, correctly';
  ui.buttons.replaceChildren(ratingBtn(AGAIN, 'Again', p[AGAIN], 'primary'));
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
  r.phase = 'shown';
  const p = previewNow(r.current);
  ui.feedback.replaceChildren(h('p', { class: 'en', text: card.en || '(no meaning on this card)' }), card.note ? h('p', { class: 'muted', lang: 'vi', text: card.note }) : null);
  ui.buttons.replaceChildren(ratingBtn(AGAIN, 'Again', p[AGAIN]), ratingBtn(HARD, 'Hard', p[HARD]), ratingBtn(GOOD, 'Good', p[GOOD], 'primary'), ratingBtn(EASY, 'Easy', p[EASY]));
}

/** Record an answer, then show the next item at once (saying it inside this tap) and save in the background. */
function answer(rating, mistakes) {
  const r = app.session;
  if (!r || !r.current) return;
  const item = r.current, now = Date.now();
  const next = rate(item.state || freshState(item.card.id, item.kind, now), rating, now);
  const entry = { id: newId(now), key: item.key, at: now, rating, mistakes, answer: (r.typed || '').slice(0, 200) };
  r.answered++;
  if (!r.seen.has(item.key) && rating >= HARD && !mistakes.length) r.right++;
  r.seen.add(item.key);
  r.items = requeue(r.items.slice(1), item, next, now);
  r.current = null;
  app.busy = true;
  db.batch([{ store: 'states', put: next }, { store: 'log', put: entry }])
    .then(requestPersist)
    .catch((e) => toast('Couldn’t save that answer: ' + ((e && e.message) || e), 8000))
    .finally(() => { app.busy = false; });
  if (r.items.length) { sayPrompt(r.items[0]); show(r.items[0]); } else drawDone();
}

function drawDone() {
  const r = app.session;
  app.session = null;
  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Done for now' })),
    h('div', { class: 'card' },
      r && r.answered ? h('p', { text: `${plural(r.answered, 'answer')} · ${r.right} of ${r.seen.size} right the first time.` }) : h('p', { text: 'Nothing is due right now.' }),
      h('a', { class: 'btn', href: '#today' }, 'Back to Today')),
  );
}

// ---------- Cards ----------
async function renderCards() {
  const [cards, states] = await Promise.all([db.all('cards'), db.all('states')]);
  cards.sort(byOrder);
  const started = new Set(states.map((s) => s.card));
  const q = h('input', { type: 'search', id: 'q', placeholder: 'Search (marks optional)', 'aria-label': 'Search cards', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
  q.value = app.cardQuery;
  const list = h('ul', { class: 'list cards' });
  const more = h('p', { class: 'hint' });
  const draw = () => {
    app.cardQuery = q.value;
    const k = plain(q.value);
    const hits = k ? cards.filter((c) => plain(c.vi).includes(k) || plain(c.en).includes(k) || c.tags.some((t) => plain(t).includes(k))) : cards;
    list.replaceChildren(...hits.slice(0, 100).map((c) => h('li', {},
      h('a', { class: 'grow cardlink', href: '#card/' + encodeURIComponent(c.id) },
        h('p', { class: 'w', lang: 'vi', text: c.vi }),
        h('small', { text: [c.en, c.tags.join(', ')].filter(Boolean).join(' · ') })),
      started.has(c.id) ? null : h('small', { class: 'pill', text: 'new' }))));
    more.textContent = hits.length > 100 ? `Showing 100 of ${hits.length}: search to narrow.` : k ? `${hits.length} found.` : '';
  };
  q.addEventListener('input', draw);
  draw();

  const file = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain', 'aria-label': 'Import cards from a CSV file' });
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (f) await importCsv(f);
  });
  const hasSample = cards.some((c) => c.source === 'sample');

  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Cards' }), h('span', { text: plural(cards.length, 'card') })),
    h('div', { class: 'card' },
      h('div', { class: 'row' },
        h('a', { class: 'btn primary', href: '#card/new' }, 'Add a word'),
        h('label', { class: 'btn file' }, 'Import CSV…', file),
        cards.length ? h('button', { type: 'button', onclick: (e) => exportCsv(e.currentTarget, cards) }, 'Export CSV') : null,
        hasSample ? null : h('button', { type: 'button', onclick: (e) => loadSample(e.currentTarget) }, 'Add sample words')),
      h('p', { class: 'hint', text: 'CSV columns: vi, en, note, tags (a header row with those names, or Vietnamese / English / Notes / Section). Words already here are skipped.' })),
    cards.length ? q : null,
    list,
    more,
  );
}

async function importCsv(f) {
  if (f.size > 5 * 1024 * 1024) { toast('That file is larger than 5 MB: too big for a word list.'); return; }
  const { cards: incoming, skipped, header } = cardsFromCsv(await f.text());
  const existing = await db.all('cards');
  const { add, dupes } = planImport(existing, incoming);
  const extra = [dupes ? `${dupes} already here` : '', skipped ? `${skipped} unreadable` : ''].filter(Boolean).join(', ');
  if (!add.length) { toast(`Nothing new to add${extra ? ` (${extra})` : ''}.`, 6000); return; }
  const how = header ? '' : '\n\nNo header row found, so the columns were read as: Vietnamese, meaning, note, tags.';
  if (!confirm(`Add ${plural(add.length, 'card')}?${extra ? ` Left out: ${extra}.` : ''}${how}`)) return;
  const now = Date.now(), order = maxOrder(existing) + 1;
  const recs = add.map((c, i) => sanitizeCard({ ...c, id: newId(now), added: now, order: order + i, source: 'import' })).filter(Boolean);
  await db.batch(recs.map((r) => ({ store: 'cards', put: r })));
  requestPersist();
  toast(`Added ${plural(recs.length, 'card')}.`);
  route();
}

async function exportCsv(btn, cards) {
  btn.disabled = true;
  try {
    const how = await shareOrDownload(`${APP}-cards-${stamp()}.csv`, toCsv(cards), 'text/csv');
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
  const tags = h('input', { type: 'text', id: 'f-tags', autocomplete: 'off', autocapitalize: 'off' });
  vi.value = c ? c.vi : '';
  en.value = c ? c.en : '';
  note.value = c ? c.note : '';
  tags.value = c ? c.tags.join(', ') : '';

  const save = async (e) => {
    e.preventDefault();
    const all = await db.all('cards');
    const rec = sanitizeCard({
      id: c ? c.id : newId(), vi: vi.value, en: en.value, note: note.value, tags: tags.value,
      added: c ? c.added : Date.now(), order: c ? c.order : maxOrder(all) + 1, source: c ? c.source : 'typed',
    });
    if (!rec) { toast('Type the Vietnamese first.'); vi.focus(); return; }
    if (all.some((o) => o.id !== rec.id && clean(o.vi) === clean(rec.vi)) && !confirm(`There's already a card for “${rec.vi}”. Save this one too?`)) return;
    await db.put('cards', rec);
    requestPersist();
    if (isNew) { // stay here for the next word
      toast(`Added “${rec.vi}”.`, 2500);
      vi.value = ''; en.value = ''; note.value = '';
      vi.focus();
    } else { toast('Saved.', 2000); location.hash = '#cards'; }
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
    h('div', { class: 'top' }, h('h1', { text: isNew ? 'Add a word' : 'Edit card' }), h('a', { href: '#cards', text: 'Cards' })),
    h('form', { class: 'card form', onsubmit: save },
      field('Vietnamese (alternatives split by /)', vi),
      field('Meaning', en),
      field('Note (shown after you answer)', note),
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
  location.hash = '#cards';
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
  return v ? `Voice: ${v.name} (on this device).`
    : `No Vietnamese voice on this device, so words aren’t said aloud. On an iPhone: Settings → Accessibility → Spoken Content → Voices → Vietnamese, then reopen ${APP}. (Online voices are never used: they would send each word to another company.)`;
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

  const voiceLine = h('p', { class: 'hint', text: voiceWords(currentVoice()) });
  watchVoices((v) => { voiceLine.textContent = voiceWords(v); });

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
      toggle('mean', 'Meaning: see the Vietnamese, recall the meaning')),
    h('div', { class: 'card' },
      h('h2', { text: 'Sound' }),
      toggle('sayPrompt', 'Say each word when it comes up (dictation)'),
      toggle('sayAnswer', 'Say the answer after you check'),
      voiceLine,
      h('button', { type: 'button', onclick: () => { if (!say('Xin chào')) toast('No Vietnamese voice on this device yet.'); } }, '🔊 Test the voice')),
    h('div', { class: 'card' },
      h('h2', { text: 'Backup' }),
      h('p', { class: 'muted', text: await lastBackupWords() }),
      h('div', { class: 'row' },
        h('button', { type: 'button', onclick: (e) => backUp(e.currentTarget) }, 'Back up now'),
        h('label', { class: 'btn file' }, 'Restore…', restore)),
      h('p', { class: 'hint', text: `Your cards and practice history live only in this browser. A backup holds all of it; save the file somewhere off this device. Deleting ${APP} from the Home Screen can delete its data, and a new Home Screen copy starts empty: back up first, then restore into the new copy.` }),
      persisted === null ? null : h('p', { class: 'hint', text: persisted ? 'Storage: kept (the browser won’t clear it to free space).' : 'Storage: the browser may clear it if the device runs short of space.' })),
    h('p', { class: 'hint', text: `${APP} ${VERSION} · no account, no server, no tracking · scheduling by FSRS (ts-fsrs, MIT)` }),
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
  registerSW();
  await route();
  if (TEST) globalThis.__app = { app, db, VERSION }; // only in test mode, for scripted checks
}

main().catch((e) => {
  // usually storage: private browsing, or storage switched off for this site
  setView(h('h1', { text: `${APP} can’t open` }),
    h('p', { text: `${APP} keeps its data in this browser's storage, and that storage isn't available right now. Private Browsing turns it off; so can a full disk.` }),
    h('p', { class: 'muted', text: String((e && e.message) || e) }));
});
