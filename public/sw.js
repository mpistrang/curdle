// Service worker: lets the installed app open and play offline.
//
// Strategy: network first, cache as fallback. Online, you always get the latest
// deploy (no stale versions after a push). Offline, the last copy is served.
// Everything the game needs is precached on install, so offline works even if
// you've only opened the app once.
//
// If you add a file the game needs offline, add it to PRECACHE and bump VERSION.
const VERSION = 'curdle-v2';
const PRECACHE = [
  '/',
  '/index.html',
  '/styles.css',
  '/js/app.js',
  '/js/game.js',
  '/js/remote.js',
  '/js/words.js',
  '/fonts/fredoka-latin.woff2',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // Drop caches from older versions.
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        // Offline. `?word=`/`?guesses=` page loads fall back to the cached page.
        const cached = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
        return cached || caches.match('/');
      }),
  );
});
