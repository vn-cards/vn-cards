// cloud.js: optional sync with a private GitHub repository the user owns. The app reads the list file (master.csv) from
// it and writes the progress (progress.json, a full backup, as io.makeBackup makes it) back. Off until an access key
// is saved in Settings; then it talks only to api.github.com, only about that one repository, only with that key.
// The key stays on this device: backups leave it out (io.makeBackup keeps only kv keys a restore accepts), and
// Settings never shows it again. The list file is untrusted text, read like any imported file (csv.js).

export const API = 'https://api.github.com';
export const MASTER = 'master.csv';
export const PROGRESS = 'progress.json';
export const MAX_MASTER = 5 * 1024 * 1024; // as for a list file picked by hand
const MAX_PROGRESS = 50 * 1024 * 1024;
const WAIT = 20000; // ms before a request is given up

/** 'owner/name', or a github.com link to one → 'owner/name'; '' if it isn't one. */
export function repoName(s) {
  const t = String(s ?? '').trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  const m = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/.exec(t);
  if (!m || /^\.+$/.test(m[2])) return '';
  return `${m[1]}/${m[2]}`;
}

/**
 * A fine-grained access key (github_pat_…), or ''. A classic key (ghp_…) is refused: it can reach every repository
 * of its owner, and this needs one repository's files only.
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

/** One request to the contents API for a file of setup.repo. raw: ask for the file itself, not its description. */
async function call(setup, path, { method = 'GET', body, raw = false, fetchFn } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), WAIT);
  try {
    return await (fetchFn || fetch)(`${API}/repos/${setup.repo}/contents/${path}`, {
      method,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error', // the key goes to this address only, never on to wherever a redirect points
      signal: ctl.signal,
      headers: {
        Authorization: `Bearer ${setup.key}`,
        Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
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
  const res = await call(setup, MASTER, { raw: true, fetchFn });
  if (!res.ok) throw new Error(trouble(res.status, MASTER));
  if (Number(res.headers.get('Content-Length')) > MAX_MASTER) throw new Error(`${MASTER} is larger than 5 MB: too big for a word list.`);
  const text = await res.text();
  if (text.length > MAX_MASTER) throw new Error(`${MASTER} is larger than 5 MB: too big for a word list.`);
  return text;
}

/**
 * Save text as progress.json, replacing what's there. sha: the version this device last wrote ('' if none). If the
 * file has changed since (another device wrote it) or this device never saw it, the current version is looked up and
 * written over: the repository's history keeps every earlier one. Returns the new version's sha. Throws with a message.
 */
export async function writeProgress(setup, text, sha, fetchFn) {
  if (text.length > MAX_PROGRESS) throw new Error('Your progress is too large to save to GitHub this way.');
  const content = toBase64(text);
  const put = (s) => call(setup, PROGRESS, { method: 'PUT', fetchFn, body: { message: 'Progress from the app', content, ...(s ? { sha: s } : {}) } });
  let res = await put(sha);
  if (res.status === 409 || res.status === 422) {
    const head = await call(setup, PROGRESS, { fetchFn });
    if (!head.ok && head.status !== 404) throw new Error(trouble(head.status, PROGRESS));
    const now = head.ok ? (await head.json()).sha : '';
    res = await put(typeof now === 'string' ? now : '');
  }
  if (!res.ok) throw new Error(trouble(res.status, PROGRESS));
  const out = await res.json().catch(() => null);
  return out && out.content && typeof out.content.sha === 'string' ? out.content.sha : '';
}

/**
 * Whether a list update must wait for a tap instead of being applied by itself: it deletes words, clears more than a
 * few meanings or notes, or the file has delete marks that couldn't be read or more rows than are read. '' = no.
 * p: csv.planSync's plan; read: csv.cardsFromCsv's result.
 */
export function needsReview(p, read) {
  if (p.counts.remove) return 'deletes';
  if (p.counts.clearMeaning + p.counts.clearNote > 10) return 'clears';
  if (read.odd.length) return 'marks';
  if (read.cut) return 'cut';
  return '';
}

/** SHA-256 of text, as hex: tells whether the progress changed since it was last sent. */
export async function digest(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}
