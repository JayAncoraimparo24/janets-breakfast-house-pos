'use strict';
const CACHE = 'janets-pos-v29';
/* On a weak connection, use the saved copy instead of waiting longer than this */
const NETWORK_WAIT_MS = 4000;
const FILES = ['./', 'manifest.json', 'css/style.css', 'assets/icons/icon-192.png', 'assets/icons/icon-512.png', 'assets/icons/icon-maskable-192.png', 'assets/icons/icon-maskable-512.png', 'assets/logo.png', 'assets/icons/favicon.png',
  ...['database','ui','auth','images','products','inventory','ingredients','units','costing','ingredient-stock','payments','pos','receipts','printer','reports','dashboard','orders','refunds','history','closing','exports','expenses','activity','backup','sync','forecast','assistant','app']
    .map(name => `js/${name}.js`)];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(file => new Request(file, {cache:'reload'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('janets-pos-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
/* Network first so updates show up. The saved copy is used when offline, or when the network is too slow. */
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  /* Some hosts redirect /index.html to /, and a redirected copy cannot open a page, so the saved ./ is used for it */
  const startPage = request.mode === 'navigate' && new URL(request.url).pathname.endsWith('/index.html');
  const saved = () => caches.match(startPage ? './' : request, {ignoreSearch:true});
  const network = fetch(request, {cache:'no-cache'}).then(response => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(request, copy));
    }
    return response;
  });
  /* If nothing is saved yet, keep waiting for the network */
  const tooSlow = new Promise(resolve => setTimeout(resolve, NETWORK_WAIT_MS)).then(async () => (await saved()) || network);
  /* Let the slow request finish and refresh the saved copy */
  event.waitUntil(network.catch(() => {}));
  event.respondWith(Promise.race([network, tooSlow]).catch(() => saved().then(hit => hit || Response.error())));
});
