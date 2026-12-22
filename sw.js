// Offline support: the app shell and word list are fetched fresh when online
// (so updates arrive) and served from the cache when offline. Audio and fonts
// are cached the first time they play or load.
const SHELL = 'hebrew-shell-v2', MEDIA = 'hebrew-media-v1';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'sync.js', 'schedule.js', 'words.js', 'manifest.webmanifest', 'icon-192.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL && k !== MEDIA).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  const media = u.pathname.includes('/audio/') || u.hostname.endsWith('gstatic.com') || u.hostname.endsWith('googleapis.com');
  if (media) {
    e.respondWith(caches.open(MEDIA).then(c => c.match(r).then(hit => hit || fetch(r).then(res => { if (res.ok || res.type === 'opaque') c.put(r, res.clone()); return res; }))));
    return;
  }
  if (u.origin !== location.origin) return;
  e.respondWith(fetch(r).then(res => { if (res.ok) caches.open(SHELL).then(c => c.put(r, res.clone())); return res; }).catch(() => caches.match(r).then(hit => hit || caches.match('index.html'))));
});
