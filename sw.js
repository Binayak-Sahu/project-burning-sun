/* Offline-first cache. Bump CACHE and V (and the ?v= tags in index.html) when you ship a change. */
const CACHE = 'burning-sun-v12';
/* Must match the ?v= on every css and js tag in index.html. Bump both together. */
const V = '12';
const ASSETS = [
  './', './index.html', './manifest.webmanifest', './assets/favicon.svg',
  './assets/icon-180.png', './assets/icon-192.png', './assets/icon-512.png', './assets/icon-maskable-512.png',
  './styles/tokens.css?v=' + V, './styles/base.css?v=' + V, './styles/layout.css?v=' + V, './styles/components.css?v=' + V,
  './js/config.js?v=' + V, './js/seed.js?v=' + V, './js/ui.js?v=' + V, './js/merge.js?v=' + V, './js/store.js?v=' + V,
  './js/sync.js?v=' + V, './js/engine.js?v=' + V, './js/timer.js?v=' + V, './js/views.js?v=' + V,
  './js/modals.js?v=' + V, './js/app.js?v=' + V
];

self.addEventListener('install', e => {
  /* cache: 'reload' skips the browser's HTTP cache, which keeps /js and
     /styles for a week. Without it a new worker could fill its fresh
     cache with last week's scripts. */
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Same-origin: cache first, refresh in the background.
   Cross-origin (fonts): network first, fall back to whatever we cached. */
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  /* The shared board is live data. Never serve it from cache — a stale
     board is worse than no board. */
  if (url.pathname.startsWith('/.netlify/')) return;

  const sameOrigin = url.origin === location.origin;

  if (sameOrigin) {
    e.respondWith(
      caches.match(e.request).then(hit => {
        const net = fetch(e.request).then(res => {
          if (res && res.ok) caches.open(CACHE).then(c => c.put(e.request, res.clone()));
          return res;
        }).catch(() => hit);
        return hit || net;
      })
    );
  } else {
    e.respondWith(
      fetch(e.request).then(res => {
        if (res && res.ok) caches.open(CACHE).then(c => c.put(e.request, res.clone()));
        return res;
      }).catch(() => caches.match(e.request))
    );
  }
});
