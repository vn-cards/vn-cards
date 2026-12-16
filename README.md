# vn-cards

Vietnamese spelling and vocabulary practice that stays on your phone.

vn-cards is for people who understand spoken Vietnamese better than they write it: it shows a meaning (and can say the word aloud), you type the Vietnamese, and it tells you exactly what differed, in a speaker's terms: **hỏi or ngã**, **ơ or o**, **gi or d**, **n or ng**. Cards come back on a spaced-repetition schedule (FSRS), so the ones you miss return sooner.

Each list of words is a **set** you can study four ways: **Flashcards** (flip and sort), **Learn** (rounds that go from picking the answer to typing it), **Practice again** (the same rounds over words you've started, as often as you like, without changing the schedule) and **Today** (the daily spaced-repetition review).

**Open it:** `https://vn-cards.github.io/vn-cards/`

**Privacy is the point.** No account, no server of its own, no analytics, no ads. Everything is stored on the device (IndexedDB). The page's Content Security Policy only lets it load from its own site, and fetch from its own site and from repositories on GitHub's API (`api.github.com/repos/`, for the optional cloud sync below, which is off until you add a key). Nothing in vn-cards sends data anywhere unless you turn cloud sync on, and then only to your repository. The policy also stops outside scripts from being loaded. (It can't block everything a browser can do, such as following a link, and since it allows GitHub repositories it can't by itself stop a script that got in from writing to someone else's; the strict script rules are what keep scripts out.) Words are said aloud only with a voice that runs on the device; online voices (such as desktop Chrome's Google voices) are never used, because they would send each word to that company.

## Using it on an iPhone

1. Open the address in Safari → Share → **Add to Home Screen**, then open vn-cards from the Home Screen. It works offline after the first visit.
2. **Voice:** Settings → Accessibility → Spoken Content → Voices → Vietnamese, download a voice, then reopen vn-cards. vn-cards Settings → Sound lists the Vietnamese voices the phone lets it use: pick one, or leave Automatic (an Enhanced or Premium voice first). iOS may not offer web apps every voice you download, such as Siri voices. Silent Mode mutes the voice: turn it off to hear words. **Keyboard:** Settings → General → Keyboard → Keyboards → Add New Keyboard → Vietnamese (Telex or VNI).
3. **Cards:** load the 30 sample words, add your own one at a time, or import a CSV file (columns `vi, en, note, tags`, or `Vietnamese, English, Notes, Section`).
4. **Back up now and then:** Settings → **Back up now** opens the share menu; save the file somewhere off the phone. A backup holds your cards and your practice history.
5. Your data lives only in this Home Screen copy. Deleting the icon can delete its data, and a new copy (a new icon or address) starts empty: back up first, add the new copy, **Restore…** the backup into it, then delete the old one.
6. Updates install the next time you close and reopen the app.

## Sets, Flashcards and Learn

- **Sets** is the home screen: one row per list, plus **All words**, each with a bar of mastered · learning · not started. A word is *mastered* once each kind of card it has (Writing, and Meaning if that's on) has passed its learning steps.
- **Flashcards:** tap to flip, then swipe right for **Know** or left for **Still learning** (or use the buttons; on a computer Space flips, → and ← sort, Ctrl+Z / ⌘Z undoes). At the end, **Keep going** goes round the Still learning pile again. Choose which side shows first and whether to shuffle. Flashcards never change your schedule; each sort is kept in your answer history (below).
- **Learn:** rounds of 7 words. A new word starts as a pick (its spelling from look-alikes, or its meaning from four), then comes back to be typed. Two right answers in a row master it. Learn saves every answer to the schedule, so its words come back in Today when they're due, and new words it starts count toward the day's new-word limit.
- **Practice again:** Learn's rounds over the words of a set you've already started, mastered or not, weakest first (the shortest memory on the schedule). A word you miss comes back first in the next round, until every word has had a right answer. It's on the set's Learn tile once the set is mastered, and as a link under the tiles before that. Practice never changes your schedule: Today still brings each word back when it's due, and its answers don't count in Today's "answered today".
- **Answer history:** every answer is kept with the card, the time, the rating (Again, Hard, Good, Easy), what you typed and the slips named. From 0.8.0 it also keeps where you answered (Today, Learn, Practice again or Flashcards), how the question was asked (a pick, typing, a card you rated yourself, or a Flashcards sort), and how long you took to first respond (to pick, check, show the meaning or flip). No time is kept when the app was put away in between, or past 10 minutes. The history stays on the device, in your backups and, with cloud sync on, in your repository's `progress.json`; it is never sent anywhere else.
- **Today** stays as before: the cards due now plus a few new ones, from the list you pick.
- **Sync lists** (Cards tab) keeps your cards in step with one master list file that you, or an assistant, keep elsewhere (same columns as import). Words matched by their Vietnamese take the file's spelling, meaning, note, lists and order; new words are added; words not in the file are kept as they are. A column the file doesn't have changes nothing. A word is deleted only when the file marks it in an optional `delete` column (x, ✓ or yes; any other text there is reported and the word kept); the delete takes its practice history with it, and Import never adds a marked word. It shows what will change before it changes anything, naming each word it would delete, and every word kept keeps its practice history.
- **Cloud sync** (Settings, optional) does the same without picking files: keep your list as `master.csv` in a private GitHub repository you own, and give vn-cards a fine-grained access key for that repository only (Contents: read and write). It then reads the list when it opens or comes back (at most every 5 minutes) and applies by itself only what changed in the list since it last applied it, so an edit you make in the app stays until the list itself changes that word. An update that deletes words, has unreadable delete marks, changes or clears many words (more than 20, or 5% of them), adds more than 500, or is the first after connecting and changes words you have, waits for you to review it. It saves your progress to `progress.json` in the same repository (a full backup, restorable in Settings) when you put the app away and a few minutes after you practise. It never writes over progress saved by another device or an earlier install: Settings asks which to keep, and a new or emptied device is offered the saved progress when it connects. The key stays on the device: it is never put in a backup, and is sent only to `api.github.com`. Only fine-grained keys are accepted; make yours for this one repository. Disconnect removes the key from the app; delete it on GitHub to cancel it.
- **Long lists** (the Cards tab, a set's words) show 100 words, then load the next 100 as you scroll. Open a word from one, save or delete it, and you're back in the same list at the same place.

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
- `js/app.js`: routes and screens · `js/viet.js`: reading Vietnamese spelling, naming each slip, and look-alike spellings for picking · `js/srs.js`: scheduling and the practice session (wraps `vendor/ts-fsrs.js`) · `js/study.js`: sets, progress, Learn and Practice again rounds, and the Flashcards piles · `js/csv.js`: import, export and Sync lists · `js/cloud.js`: the optional cloud sync with a private GitHub repository · `js/speak.js`: on-device voices and the voice picked in Settings · `js/swipe.js`: tap and swipe on a card · `js/sample.js`: the sample deck · `js/ui.js`: the `h()` element helper, toast, share-or-download · `js/db.js`: IndexedDB stores · `js/io.js`: backup and restore, checking every record read from a file.
- `tools/check_release.py` runs before every commit (git pre-commit hook): it refuses personal data, outside addresses in the app, a missing or loosened security policy, an app file missing from the offline list, versions out of step, and a module without tests. `tools/make_icons.py` redraws the icons.

**Hosting note.** Browsers treat every GitHub Pages site under one account (`<account>.github.io/...`) as a single site: they share storage and service workers. Host vn-cards on an account, organization or custom domain that serves nothing else, or any other page there could read its data.

Third-party code: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
