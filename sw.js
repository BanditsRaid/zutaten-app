/* Service Worker: erst Netz, bei fehlender Verbindung aus dem Cache.
 * So kommen Änderungen sofort an und die App startet trotzdem offline. */
const CACHE = 'zutaten-v6';
const FILES = ['./', 'index.html', 'style.css', 'parser.js', 'vocab.js', 'nutrition.js', 'off.js', 'scanner.js', 'bls.js', 'share.js', 'app.js',
  'bls.json', 'vendor/zxing.min.js', 'manifest.json', 'icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});
