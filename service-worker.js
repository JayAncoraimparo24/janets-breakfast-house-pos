'use strict';
const CACHE = 'janets-pos-v20';
const FILES = ['./', 'index.html', 'manifest.json', 'css/style.css', 'assets/icons/icon-192.png', 'assets/icons/icon-512.png', 'assets/logo.png', 'assets/icons/favicon.png',
  ...['database','ui','auth','images','products','inventory','payments','pos','receipts','reports','dashboard','expenses','backup','app']
    .map(name => `js/${name}.js`)];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(file => new Request(file, {cache:'reload'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('janets-pos-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
/* Network first so updates show up; the cache is used when offline */
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  event.respondWith(fetch(request, {cache:'no-cache'}).then(response => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(request, copy));
    }
    return response;
  }).catch(() => caches.match(request, {ignoreSearch:true}).then(hit => hit || Response.error())));
});
