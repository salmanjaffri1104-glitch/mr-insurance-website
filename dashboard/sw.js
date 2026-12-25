// Mr Insurance Dashboard — service worker (v31p, 25 Dec 2026)
// Kaam: (1) dashboard band ho tab bhi naye client message ki
// notification, (2) page hamesha taaza network se, magar network
// fail ho to cache se khul jaye — ERR_FAILED wala khali page kabhi
// na aaye (Ali Chrome screenshot, 25 Dec 2026).
var SHELL_CACHE = 'mi-dashboard-shell-v31p';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) {
  // Purani cache saaf, magar apni shell cache rehne do taake
  // network fail par page cache se khul sake. Page nahi torta.
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === SHELL_CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
      .catch(function () {})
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

var OFFLINE_HTML = '<!doctype html><html lang="ur"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Mr Insurance Dashboard</title></head>' +
  '<body style="font-family:sans-serif;text-align:center;padding:48px 20px;background:#0b3d2e;color:#fff">' +
  '<h2>Internet nahi mil raha</h2>' +
  '<p>Dashboard khulne ke liye internet chahiye. Internet check karke dobara koshish karein.</p>' +
  '<button onclick="location.reload()" style="font-size:17px;padding:12px 28px;border:0;border-radius:24px;background:#c9a227;color:#0b3d2e;font-weight:bold">Dobara koshish karein</button>' +
  '</body></html>';

// Sirf dashboard ki apni GET files sambhalo. API, doosri website aur
// POST waghera ko bilkul na chhero (purana SW sab rokta tha).
self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/dashboard/') !== 0 && url.pathname !== '/dashboard') return;
  // app-version.json aur sw.js hamesha network se, cache fallback nahi
  // (version check purana na ho). Network fail par browser khud sambhale.
  if (/\/(app-version\.json|sw\.js)$/.test(url.pathname)) return;

  var isPage = req.mode === 'navigate' ||
    /\/dashboard\/?$/.test(url.pathname) ||
    /\/dashboard\/index\.html$/.test(url.pathname);

  event.respondWith(
    // Navigate request ko init ke saath fetch karna Chrome mein
    // error deta hai, is liye hamesha URL se taaza fetch karo.
    fetch(url.href, { cache: 'no-store', credentials: 'same-origin' })
      .then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(SHELL_CACHE).then(function (c) {
            return c.put(isPage ? '/dashboard/' : url.pathname, copy);
          }).catch(function () {});
        }
        return res;
      })
      .catch(function () {
        // Network fail: cache se kholo, page na tore.
        return caches.open(SHELL_CACHE).then(function (c) {
          return c.match(isPage ? '/dashboard/' : url.pathname, { ignoreSearch: true });
        }).then(function (hit) {
          if (hit) return hit;
          if (isPage) {
            return new Response(OFFLINE_HTML, {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' }
            });
          }
          return new Response('', { status: 503, statusText: 'Offline' });
        }).catch(function () {
          return new Response(OFFLINE_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
        });
      })
  );
});
