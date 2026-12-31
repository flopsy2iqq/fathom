// Offline copy. The network wins, so an update shows up on the next visit.
const CACHE = 'fathom-2'
const FILES = ['./', 'style.css', 'icon.svg', 'manifest.webmanifest', 'fonts/sofia-latin.woff2', 'fonts/sofia-cyrillic.woff2', 'fonts/sofia-number.woff2', 'firmware/fathom.bin', 'firmware/fathom-flash.bin',
  ...['app', 'chart', 'dac', 'dsp', 'fake', 'rom', 'scene', 'text', 'ui'].map(name => `src/${name}.js`)]
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())))
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())))
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return
  e.respondWith(fetch(e.request).then(reply => {
    if (reply.ok) { const copy = reply.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))) }
    return reply
  }).catch(() => caches.match(e.request, { ignoreSearch: true })))
})
