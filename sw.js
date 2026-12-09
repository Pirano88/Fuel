// Offline-first service worker for UK Fuel & EV Journey Cost Calculator.
// Bump VERSION whenever app shell files change.
const VERSION = 'fuel-v4';

const SHELL = [
  './',
  './index.html',
  './styles.css?v=4',
  './manifest.webmanifest',
  './data/prices.json',
  './js/constants.js',
  './js/calc.js',
  './js/storage.js',
  './js/api.js',
  './js/icons.js',
  './js/app.js?v=4',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-192.png',
  './icons/maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => Promise.all(
        SHELL.map((url) => fetch(url, { cache: 'no-cache' })
          .then((res) => (res.ok ? cache.put(url, res) : null)))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Live FX API always goes straight to network
  if (/frankfurter/.test(url.hostname)) return;

  // Same-origin app shell & data: revalidate via network (no stale HTTP cache skew), fall back to SW cache offline
  if (url.origin === location.origin) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok && res.status === 200) {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((cached) => cached || caches.match('./index.html')))
    );
  }
});
