// sw.js: offline support. Caches the app's own files on install, then serves them from that cache.
// It never contacts any other site.
// Every release bumps VERSION here AND in js/config.js; every file the app needs goes in FILES
// (tools/check_release.py checks both, and the release test fetches every file listed).

const VERSION = 'vn-cards-v0.10.0';
const PREFIX = VERSION.slice(0, VERSION.lastIndexOf('-v') + 1); // 'vn-cards-': this app's caches, and only those
const FILES = [
  './',
  'index.html',
  'app.css',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-512-maskable.png',
  'icons/apple-touch-icon.png',
  'js/app.js',
  'js/config.js',
  'js/csv.js',
  'js/cloud.js',
  'js/db.js',
  'js/io.js',
  'js/sample.js',
  'js/speak.js',
  'js/srs.js',
  'js/study.js',
  'js/swipe.js',
  'js/ui.js',
  'js/viet.js',
  'vendor/ts-fsrs.js',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never installs stale copies
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never handle other sites
  if (url.pathname.includes('/tests/') || url.pathname.includes('/.private/')) return;
  e.respondWith((async () => {
    // the tests page and everything it loads come from the server, never this cache, so a live test run checks
    // what was published (an old cache once made a new tests page run old code: four false failures)
    const client = e.clientId ? await self.clients.get(e.clientId) : null;
    if (client && new URL(client.url).pathname.includes('/tests/')) return fetch(req);
    // look only in this version's own cache, never in caches other pages on this origin may have made
    const c = await caches.open(VERSION);
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') return (await c.match('index.html')) || fetch(req);
    return fetch(req);
  })());
});
