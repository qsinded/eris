// Network first, so an update on the PC shows up at once. The saved copy only
// lets the app open and say that the PC cannot be reached.
const CACHE = 'eris';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    // An offline PC can leave a request hanging instead of failing.
    fetch(e.request.url, { signal: AbortSignal.timeout(5000) })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(url.pathname, copy)));
          return res;
        }
        return caches.match(url.pathname).then((hit) => hit ?? res);
      })
      .catch(() => caches.match(url.pathname).then((hit) => hit ?? Response.error())),
  );
});

self.addEventListener('push', (e) => {
  const { title, body, chat, clip } = e.data.json();
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((open) => {
      // Only chats show their own news on screen; a clip alert has no chat.
      if (chat && open.some((c) => c.visibilityState === 'visible')) return;
      return self.registration.showNotification(title, { body, tag: chat ?? body, renotify: true, icon: 'icon-192.png', badge: 'badge.png', data: chat ?? `clip:${encodeURIComponent(clip)}` });
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((open) => {
      if (!open.length) return self.clients.openWindow(`/#${e.notification.data}`);
      open[0].postMessage({ open: e.notification.data });
      return open[0].focus();
    }),
  );
});
