// Mr Insurance Dashboard — service worker (23 Dec 2026)
// Kaam sirf itna: dashboard band ho tab bhi naye client message ki
// notification dikhana. Koi data cache nahi hota.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) {
  // v31h: purani cache saaf, mobile par naya code pakka aaye
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});
self.addEventListener('push', function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; }
  catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  var title = data.title || 'New client message';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || 'Dashboard Inbox mein naya message aya hai.',
    icon: 'logo.png',
    badge: 'logo.png',
    tag: 'mr-insurance-inbox',
    renotify: true,
    vibrate: [300, 150, 300, 150, 300],
    data: { url: data.url || '/dashboard/' }
  }));
});
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || '/dashboard/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].url.indexOf('/dashboard') !== -1 && 'focus' in list[i]) return list[i].focus();
      }
      return self.clients.openWindow(url);
    })
  );
});
// PWA install (desktop/mobile) ke liye fetch handler — data cache nahi,
// sab network se seedha. Dashboard ki apni files (page, app.js, sw.js)
// hamesha no-store: purani cache wali file kabhi na chale, warna fix
// upload ke baad bhi mobile par purana code chalta rehta hai
// (Ali, 25 Dec 2026 — scroll fix nazar nahi aaya tha).
self.addEventListener('fetch', function (event) {
  var url = event.request.url;
  var fresh = event.request.mode === 'navigate' ||
    /\/dashboard\/(index\.html|app\.js|sw\.js|app-version\.json)(\?|$)/.test(url) ||
    /\/dashboard\/?(\?|$)/.test(url);
  if (fresh) {
    event.respondWith(
      fetch(event.request, { cache: 'no-store' }).catch(function () {
        return fetch(event.request);
      })
    );
  } else {
    event.respondWith(fetch(event.request));
  }
});
