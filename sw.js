importScripts('https://www.gstatic.com/firebasejs/10.14.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyDeUCJf9UCJOlrLzDhb10EgDJdc-C68Avs",
  authDomain: "appulei.firebaseapp.com",
  projectId: "appulei",
  storageBucket: "appulei.firebasestorage.app",
  messagingSenderId: "113329898258",
  appId: "1:113329898258:web:bbeb4f2bfa8cfc234b69cb"
});

firebase.messaging();

const CACHE_NAME = 'uley-pwa-v12';
const SHELL = ['./index.html', './app.js?v=13', './week-schedule.js?v=1', './manifest.json', './icon.jpg'];
const CDN = new Set(['https://cdn.tailwindcss.com/', 'https://cdn.jsdelivr.net/npm/chart.js']);
const scopeUrl = path => new URL(path, self.registration.scope).href;
const SHELL_URLS = new Set(SHELL.map(scopeUrl));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL.map(path => new Request(scopeUrl(path), {cache: 'reload'})));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      await Promise.allSettled([...CDN].map(async url => {
        const request = new Request(url, {mode: 'no-cors', cache: 'reload'});
        const response = await fetch(request, {signal: controller.signal});
        if (response.ok || response.type === 'opaque') await cache.put(request, response);
      }));
    } finally {
      clearTimeout(timeout);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('uley-pwa-') && key !== CACHE_NAME)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate' && request.url.startsWith(self.registration.scope)) {
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(CACHE_NAME);
      return (await cache.match(scopeUrl('./index.html'))) || Response.error();
    }));
  } else if (SHELL_URLS.has(request.url) || CDN.has(request.url)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if ((response.ok || response.type === 'opaque') && CDN.has(request.url)) {
        try { await cache.put(request, response.clone()); } catch (_) { /* online use still works */ }
      }
      return response;
    })());
  }
});

// Обработка клика по Push-уведомлению
self.addEventListener('notificationclick', (event) => {
  event.notification.close(); // Закрываем шторку уведомления

  const targetUrl = new URL('./', self.registration.scope).href;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // Ищем, не открыто ли уже приложение во вкладке
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          return client.focus();
        }
      }
      // Если приложение не открыто, открываем его в новом окне/вкладке
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});