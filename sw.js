// Offline app shell: the page, scripts, fonts and the bundled Whisper runtime are cached on first visit.
// Model files are cached by the page itself (Cache API, "transformers-cache"), so they survive offline too.
const CACHE = 'auto-caption-v1';
const SHELL = [
  './', 'index.html', 'style.css', 'app.js', 'asr-worker.js', 'decode.js', 'align.js',
  'captions.js', 'kinetic.js', 'export.js', 'manifest.json',
  'icons/icon-192.png', 'icons/icon-512.png',
  'vendor/transformers.min.js',
  'fonts/NotoNastaliqUrdu.woff2', 'fonts/NotoNaskhArabic.woff2', 'fonts/Poppins-Black.woff2',
  'fonts/Anton.woff2', 'fonts/BebasNeue.woff2', 'fonts/DancingScript.woff2', 'fonts/Pacifico.woff2'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // Cache first; fill the cache from the network the first time (wasm runtime, fonts, icons).
  e.respondWith(caches.open(CACHE).then((c) => c.match(req).then((hit) => {
    if (hit) return hit;
    return fetch(req).then((res) => {
      if (res && res.ok && res.type === 'basic') c.put(req, res.clone());
      return res;
    }).catch(() => caches.match('index.html'));
  })));
});
