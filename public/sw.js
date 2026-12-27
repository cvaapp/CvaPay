const CACHE = 'cvapay-v1';
const SHELL = ['/', '/index.html', '/manifest.json'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Never cache API, payments, orders or auth
  if (
    event.request.method !== 'GET' ||
    url.pathname.startsWith('/auth') ||
    url.pathname.startsWith('/order') ||
    url.pathname.startsWith('/my-orders') ||
    url.pathname.startsWith('/pay-card') ||
    url.pathname.startsWith('/create-order') ||
    url.pathname.startsWith('/giftcard') ||
    url.pathname.startsWith('/rate') ||
    url.pathname.startsWith('/banks') ||
    url.pathname.startsWith('/admin')
  ) {
    return;
  }

  // Network first, cache fallback
  event.respondWith(
    fetch(event.request)
      .then(response => {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(event.request, copy));
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});