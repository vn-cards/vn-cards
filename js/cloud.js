// cloud.js: optional sync with a private GitHub repository the user owns. The app reads the list file (master.csv) from
// it and writes the progress (progress.json, a full backup, as io.makeBackup makes it) back. Off until an access key
// is saved in Settings; then it talks only to api.github.com, only about that one repository, only with that key.
// The key stays on this device: backups leave it out (io.makeBackup keeps only kv keys a restore accepts), and
// Settings never shows it again. The list file is untrusted text, read like any imported file (csv.js).
// Progress is never written over a version this device hasn't seen: a clash waits for the user to choose (app.js).

export const API = 'https://api.github.com';
export const MASTER = 'master.csv';
export const PROGRESS = 'progress.json';
export const MAX_MASTER = 5 * 1024 * 1024; // as for a list file picked by hand
const MAX_PROGRESS = 50 * 1024 * 1024;
const MAX_ABOUT = 4 * 1024 * 1024; // a file's description (under 1 MB GitHub includes the file, base64)
const WAIT = 20000; // ms before a request is given up, reading the answer included
const MANY_NEW = 500; // more new words than this at once waits for a tap

/** 'owner/name', or a github.com link to one → 'owner/name'; '' if it isn't one. */
export function repoName(s) {
  const t = String(s ?? '').trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  const m = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/.exec(t);
  if (!m || /^\.+$/.test(m[2])) return '';
  return `${m[1]}/${m[2]}`;
}

/**
 * A fine-grained access key (github_pat_…), or ''. A classic key (ghp_…) is refused. Only the form is checked: which
 * repositories a fine-grained key reaches is set when it is made (the steps say: this one repository only).
 */
export function keyOf(s) {
  const t = String(s ?? '').trim();
  return /^github_pat_[A-Za-z0-9_]{30,250}$/.test(t) ? t : '';
}

/** Text → base64 of its UTF-8 bytes (what the contents API takes). */
export function toBase64(text) {
  const bytes = new TextEncoder().encode(String(text));
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Base64 of UTF-8 bytes → text (a byte-order mark at the start is dropped). */
export function fromBase64(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

class TooBig extends Error {}

/** An answer's body as text, at most cap bytes: reading stops past that, whatever the headers claim. */
async function readBody(res, cap) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text();
    if (t.length > cap) throw new TooBig();
    return t;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) { reader.cancel().catch(() => {}); throw new TooBig(); }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return new TextDecoder().decode(all);
}

const ACCEPT = { raw: 'application/vnd.github.raw+json', object: 'application/vnd.github.object+json', json: 'application/vnd.github+json' };

/**
 * One request to the contents API for a file of setup.repo, answer read whole within WAIT ms and at most cap bytes.
 * Returns { ok, status, text }. accept: raw (the file itself), object (its description, any size) or json.
 */
async function call(setup, path, { method = 'GET', body, accept = 'json', cap = MAX_ABOUT, fetchFn } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), WAIT);
  try {
    let res;
    try {
      res = await (fetchFn || fetch)(`${API}/repos/${setup.repo}/contents/${path}`, {
        method,
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error', // the key goes to this address only, never on to wherever a redirect points
        signal: ctl.signal,
        headers: {
          Authorization: `Bearer ${setup.key}`,
          Accept: ACCEPT[accept],
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new Error('Couldn’t reach GitHub: no connection, or the repository has moved or been renamed.');
    }
    return { ok: res.ok, status: res.status, text: res.ok ? await readBody(res, cap) : '' };
  } finally { clearTimeout(timer); }
}

/** What a refusal from GitHub means, in words. */
export function trouble(status, file) {
  if (status === 401) return 'GitHub refused the access key: it may have expired or been deleted. Add a new one in Settings.';
  if (status === 403 || status === 429) return 'GitHub refused: the key may lack Contents access to this repository, or there were too many requests (try again later).';
  if (status === 404) return file === MASTER ? `No ${MASTER} found: check the repository name, and that the key was made for that repository.` : 'Repository not found: check its name, and that the key was made for it.';
  return `GitHub answered with an error (${status}).`;
}

/** The list file's text. Throws with a message to show. */
export async function readMaster(setup, fetchFn) {
  let r;
  try { r = await call(setup, MASTER, { accept: 'raw', cap: MAX_MASTER, fetchFn }); } catch (e) {
    if (e instanceof TooBig) throw new Error(`${MASTER} is larger than 5 MB: too big for a word list.`);
    throw e;
  }
  if (!r.ok) throw new Error(trouble(r.status, MASTER));
  return r.text;
}

/** A version id from a file's description ('' if there isn't one). It goes in a request body, never in an address. */
function shaOf(json) {
  try {
    const o = JSON.parse(json);
    return o && typeof o.sha === 'string' && /^[0-9A-Za-z]{1,100}$/.test(o.sha) ? o.sha : '';
  } catch { return ''; }
}

/** The saved progress: { sha, text }, or null when there is none yet. Throws with a message. */
export async function readProgress(setup, fetchFn) {
  try {
    const about = await call(setup, PROGRESS, { accept: 'object', fetchFn });
    if (about.status === 404) return null;
    if (!about.ok) throw new Error(trouble(about.status, PROGRESS));
    const file = await call(setup, PROGRESS, { accept: 'raw', cap: MAX_PROGRESS, fetchFn });
    if (!file.ok) throw new Error(trouble(file.status, PROGRESS));
    return { sha: shaOf(about.text), text: file.text };
  } catch (e) {
    if (e instanceof TooBig) throw new Error(`The ${PROGRESS} on GitHub is too large to read.`);
    throw e;
  }
}

/**
 * Save text as progress.json over version sha ('' when this device knows of none). GitHub refuses (409 or 422) when the
 * file is there and isn't that version: then nothing is written and { clash: true } comes back, for the caller to sort
 * out. Otherwise { sha } of the new version. Throws with a message.
 */
export async function writeProgress(setup, text, sha, fetchFn) {
  if (text.length > MAX_PROGRESS) throw new Error('Your progress is too large to save to GitHub this way.');
  const r = await call(setup, PROGRESS, { method: 'PUT', fetchFn, body: { message: 'Progress from the app', content: toBase64(text), ...(sha ? { sha } : {}) } });
  if (r.status === 409 || r.status === 422) return { clash: true };
  if (!r.ok) throw new Error(trouble(r.status, PROGRESS));
  let out = null;
  try { out = JSON.parse(r.text); } catch { /* no description came back */ }
  return { sha: out && out.content && typeof out.content.sha === 'string' ? out.content.sha : '' };
}

/** What a saved progress file holds, for a message: { at (ms, 0 if unknown), words, answers }. */
export function progressSummary(text) {
  try {
    const o = JSON.parse(text);
    const st = (o && typeof o.stores === 'object' && o.stores) || {};
    const n = (k) => (Array.isArray(st[k]) ? st[k].length : 0);
    const at = Date.parse(o.exportedAt);
    return { at: Number.isFinite(at) ? at : 0, words: n('cards'), answers: n('log') };
  } catch { return { at: 0, words: 0, answers: 0 }; }
}

/** SHA-256 of text, as hex: tells whether the progress changed since it was last sent. */
export async function digest(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A saved progress file's mark: what digest(makeBackup(dump, 0)) gave for the same records ('' if unreadable). */
export async function markOf(text) {
  let o;
  try { o = JSON.parse(text); } catch { return ''; }
  if (!o || typeof o !== 'object' || Array.isArray(o) || !('exportedAt' in o)) return '';
  o.exportedAt = new Date(0).toISOString();
  return digest(JSON.stringify(o));
}

/**
 * Whether a list update must wait for a tap instead of being applied by itself; '' = no. It waits when it deletes
 * words, the file has delete marks that couldn't be read or more rows than are read, it is the first since connecting
 * and changes words already here, it clears more than 10 meanings or notes, it changes or takes lists from more than
 * max(20, 5%) of the words, or adds more than MANY_NEW. p: csv.planSync's plan; read: csv.cardsFromCsv's result;
 * first: no list has been applied since connecting; size: how many words are here.
 */
export function needsReview(p, read, { first = false, size = 0 } = {}) {
  const n = p.counts;
  const edits = (n.spelling || 0) + (n.meaning || 0) + (n.note || 0) + (n.example || 0) + (n.clearMeaning || 0) + (n.clearNote || 0) + (n.clearExample || 0);
  const many = Math.max(20, Math.ceil(size * 0.05));
  if (n.remove) return 'deletes';
  if (read.odd.length) return 'marks';
  if (read.cut) return 'cut';
  if (first && (edits || n.leave)) return 'first';
  if ((n.clearMeaning || 0) + (n.clearNote || 0) + (n.clearExample || 0) > 10) return 'clears';
  if (edits > many) return 'edits';
  if ((n.leave || 0) > many) return 'lists';
  if ((n.add || 0) > MANY_NEW) return 'adds';
  return '';
}
