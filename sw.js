/* Scoop service worker: cache the whole app so it works offline. Change the cache name whenever any listed file changes, hub-config.js included, or phones keep the old one. */
var CACHE = 'scoop-hub-11';
var URLS = [
  "./",
  "back.js",
  "commanders.json",
  "fonts/barlow-condensed-latin-500-normal.woff2",
  "fonts/barlow-condensed-latin-600-normal.woff2",
  "fonts/barlow-condensed-latin-700-normal.woff2",
  "fonts/bricolage-grotesque-latin-600-normal.woff2",
  "fonts/bricolage-grotesque-latin-700-normal.woff2",
  "fonts/bricolage-grotesque-latin-800-normal.woff2",
  "fonts/dm-sans-latin-400-normal.woff2",
  "fonts/dm-sans-latin-500-normal.woff2",
  "fonts/dm-sans-latin-700-normal.woff2",
  "fonts/inter-latin-400-normal.woff2",
  "fonts/inter-latin-500-normal.woff2",
  "fonts/inter-latin-600-normal.woff2",
  "fonts/inter-latin-700-normal.woff2",
  "hub-config.js",
  "hub.js",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-192.png",
  "icons/icon-maskable-512.png",
  "index.html",
  "manifest.webmanifest",
  "privacy.html",
  "stats/",
  "stats/index.html",
  "stats/stats-core.js",
  "stats/stats.js"
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { 
    /* 'reload' skips the browser's own cache, which can hand back the previous version for a few minutes */
    return c.addAll(URLS.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  var updated = false;
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('scoop-') === 0 && k !== CACHE; }).map(function (k) { updated = true; return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }).then(function () {
    /* Anything already open is still the old version: reload it. A game in progress is saved and comes back. */
    if (!updated) return;
    return self.clients.matchAll({ type: 'window' }).then(function (list) {
      list.forEach(function (c) { if (c.navigate) c.navigate(c.url).catch(function () { /* it updates on the next open */ }); });
    });
  }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.indexOf('/.well-known/') === 0) return;        // always fetch fresh (Digital Asset Links)
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
    if (hit) return hit;
    return fetch(req).catch(function () {
      if (req.mode === 'navigate') return caches.match('./index.html');
      return Response.error();
    });
  }));
});
