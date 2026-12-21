const CACHE_NAME = 'mafia-man-shell-v16';
const SHELL = [
  './',
  './index.html',
  './admin-panel.css',
  './luxury-enhancements.css?v=a292c7a9',
  './mafia-cinematic.css?v=cinematic-audio-20261202-0812',
  './mafia-theme.css?v=1',
  './mafia-pages-v2.css?v=2',
  './mafia-man-royal.css?v=4',
  './mafia-man-final-fixes.css?v=20261204-2',
  './mafia-navigation-pages.css?v=20261204-11',
  './mafia-responsive.css?v=20261205-1',
  './admin-panel.js',
  './mafia-navigation-pages.js?v=20261221-1',
  './mafia-mobile-luxury-v1.css?v=20261221-1',
  './mafia-man.webmanifest',
  './icons/mafia-man.svg'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put('./index.html', copy));
        return response;
      }).catch(async () => (await caches.match('./index.html')) || Response.error())
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
