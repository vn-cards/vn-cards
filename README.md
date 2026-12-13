# vn-cards

Vietnamese spelling and vocabulary practice that stays on your phone.

vn-cards is for people who understand spoken Vietnamese better than they write it: it shows a meaning (and can say the word aloud), you type the Vietnamese, and it tells you exactly what differed, in a speaker's terms: **hỏi or ngã**, **ơ or o**, **gi or d**, **n or ng**. Cards come back on a spaced-repetition schedule (FSRS), so the ones you miss return sooner.

**Open it:** `https://vn-cards.github.io/vn-cards/` (once it's live)

**Privacy is the point.** No account, no server, no analytics, no ads. Everything is stored on the device (IndexedDB). The page's Content Security Policy only lets it load and fetch from its own site, so the app has no way to send your data to anyone else. (A policy set in the page can't block everything a browser can do, such as following a link, but nothing in vn-cards sends data, and outside scripts can't be loaded into it.) Words are said aloud only with a voice that runs on the device; online voices (such as desktop Chrome's Google voices) are never used, because they would send each word to that company.

## Using it on an iPhone

1. Open the address in Safari → Share → **Add to Home Screen**, then open vn-cards from the Home Screen. It works offline after the first visit.
2. **Voice:** Settings → Accessibility → Spoken Content → Voices → Vietnamese, download a voice, then reopen vn-cards. Silent Mode mutes the voice: turn it off to hear words. **Keyboard:** Settings → General → Keyboard → Keyboards → Add New Keyboard → Vietnamese (Telex or VNI).
3. **Cards:** load the 30 sample words, add your own one at a time, or import a CSV file (columns `vi, en, note, tags`, or `Vietnamese, English, Notes, Section`).
4. **Back up now and then:** Settings → **Back up now** opens the share menu; save the file somewhere off the phone. A backup holds your cards and your practice history.
5. Your data lives only in this Home Screen copy. Deleting the icon can delete its data, and a new copy (a new icon or address) starts empty: back up first, add the new copy, **Restore…** the backup into it, then delete the old one.
6. Updates install the next time you close and reopen the app.

## How checking works

- Old and new tone placement count as the same spelling (*hoà* / *hòa*, *thuỷ* / *thủy*), and so do *i* / *y* after a consonant (*kỹ* / *kĩ*, *quý* / *quí*).
- A card can list alternatives split by `/` (`cảm ơn / cám ơn`); text in brackets is a note, not part of the answer.
- After a miss, type the word once correctly to move on: it comes back in about a minute, then on a growing schedule.
- **Today** counts your slips over the last 7 days by kind (hỏi ↔ ngã, d ↔ gi…), so you can see which ones keep catching you.
- **New words start with a pick:** the first time a Writing card comes up, you pick its spelling from look-alikes (hỏi and ngã swapped, d / gi, s / x, n / ng, other tones). Right: it comes back in a few minutes to be typed. Wrong: the slip is named and you type the word once. Settings can switch this off.
- **Meaning cards** (see the Vietnamese, recall the meaning): tap the card to see the meaning, then swipe right for Good or left for Again, or use the buttons. On a computer: Space or Enter shows the meaning, then 1–4 rate it.
- **Undo last answer** (under the card, or Ctrl+Z / ⌘Z) takes back the answer you just gave: the card's schedule goes back to what it was and the card shows again. One step only.
- **Light or dark:** follows the phone by default; Settings → Display can keep it Light or Dark.
- **Lists are tags.** A card's tags (from the CSV's tags or Section column, or typed on the card) are its lists. **Today → New words from** picks the list new words come from; words already started keep coming back when due, whatever their list. The Cards search finds a list by its tag. **Importing a list** adds its new words, and a word you already have joins the list too (it gets the file's tags; its meaning, note and practice stay as they are).

## Development

No build step. Serve the folder over HTTP (`python -m http.server`) and open `index.html`; `index.html?test=1` (on localhost only) runs without the service worker and adds a button that makes every practised card due now. `tests/` runs the tests, locally and on the live site.

- `js/config.js`: the app's name and version. **Every release bumps VERSION there and in `sw.js`.**
- `js/app.js`: routes and screens · `js/viet.js`: reading Vietnamese spelling, naming each slip, and look-alike spellings for picking · `js/srs.js`: scheduling and the practice session (wraps `vendor/ts-fsrs.js`) · `js/csv.js`: import and export · `js/speak.js`: on-device voice · `js/swipe.js`: tap and swipe on a card · `js/sample.js`: the sample deck · `js/ui.js`: the `h()` element helper, toast, share-or-download · `js/db.js`: IndexedDB stores · `js/io.js`: backup and restore, checking every record read from a file.
- `tools/check_release.py` runs before every commit (git pre-commit hook): it refuses personal data, outside addresses in the app, a missing or loosened security policy, an app file missing from the offline list, versions out of step, and a module without tests. `tools/make_icons.py` redraws the icons.

**Hosting note.** Browsers treat every GitHub Pages site under one account (`<account>.github.io/...`) as a single site: they share storage and service workers. Host vn-cards on an account, organization or custom domain that serves nothing else, or any other page there could read its data.

Third-party code: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
