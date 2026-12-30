// Mr Insurance Dashboard — service worker (v33, 26 Dec 2026)
// Kaam: (1) dashboard band ho tab bhi naye client message ki
// notification, (2) naya version seedha khule — har change ke baad
// "Internet nahi mil raha" wala page na aaye (Ali, 25 Dec 2026).
//
// Asal wajah purani thi: har version par cache ka naam badal jata
// tha, activate purani shell cache saaf kar deta tha, nayi cache
// khali hoti thi — phir zara sa network jhatka aaye to offline
// page aa jata tha. Ab cache ka naam HAMESHA aik hi hai, shell
// install par pehle se save ho jati hai, network fail par 3 dafa
// dobara koshish hoti hai, aur offline page khud har 3 second
// baad dobara khulne ki koshish karta hai.
var SHELL_CACHE = 'mi-dashboard-shell';

self.addEventListener('install', function (event) {
  self.skipWaiting();
  // Shell pehle se cache mein rakh lo taake pehli navigation par
  // bhi cache khali na ho.
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (c) {
      return Promise.all([
        fetch('/dashboard/', { cache: 'no-store', credentials: 'same-origin' })
          .then(function (r) { if (r && r.ok) return c.put('/dashboard/', r); })
          .catch(function () {}),
        fetch('/dashboard/app.js?v=34q', { cache: 'no-store', credentials: 'same-origin' })
          .then(function (r) { if (r && r.ok) return c.put('/dashboard/app.js', r); })
          .catch(function () {})
      ]);
    }).catch(function () {})
  );
});
self.addEventListener('activate', function (event) {
  // Sirf purani version-wali cache saaf karo, shell cache kabhi nahi.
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
  var isCall = data.kind === 'call';
  var isMissed = data.kind === 'missed-call';
  // Call kaat di gayi: ghanti notification hatao, khula dashboard
  // incoming screen band kare (v33o).
  if (data.kind === 'call-cancel') {
    event.waitUntil(Promise.all([
      self.registration.getNotifications({ tag: 'mr-insurance-call' })
        .then(function (list) { list.forEach(function (n) { n.close(); }); })
        .catch(function () {}),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        .then(function (list) { list.forEach(function (c) { c.postMessage({ kind: 'call-cancel' }); }); })
        .catch(function () {})
    ]));
    return;
  }
  event.waitUntil(Promise.all([
    isMissed ? Promise.all([
      self.registration.getNotifications({ tag: 'mr-insurance-call' })
        .then(function (list) { list.forEach(function (n) { n.close(); }); })
        .catch(function () {}),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        .then(function (list) { list.forEach(function (c) { c.postMessage({ kind: 'call-cancel' }); }); })
        .catch(function () {})
    ]) : Promise.resolve(),
    self.registration.showNotification(title, {
      body: data.body || 'Dashboard Inbox mein naya message aya hai.',
      icon: 'logo.png',
      badge: 'logo.png',
      tag: isCall ? 'mr-insurance-call' : isMissed ? 'mr-insurance-missed' : 'mr-insurance-inbox',
      renotify: true,
      requireInteraction: isCall,
      vibrate: isCall ? [500, 200, 500, 200, 500, 200, 500] : [300, 150, 300, 150, 300],
      data: { url: data.url || '/dashboard/' }
    }),
    // Dashboard khula ho to wahan ghanti/awaz bajane ke liye khabar.
    isCall ? self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(function (list) { list.forEach(function (c) { c.postMessage({ kind: 'call' }); }); })
      .catch(function () {}) : Promise.resolve()
  ]));
});
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || '/dashboard/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      if (url.indexOf('http') === 0) return self.clients.openWindow(url);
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
  '<script>setTimeout(function(){location.reload();},3000);<\/script>' +
  '</body></html>';

// Network jhatka (connection reset / nayi file abhi phail rahi ho)
// par foran offline page nahi — 3 dafa dobara koshish karo.
function fetchRetry(url, tries) {
  return fetch(url, { cache: 'no-store', credentials: 'same-origin' })
    .catch(function (err) {
      if (tries <= 1) throw err;
      return new Promise(function (res) { setTimeout(res, 700); })
        .then(function () { return fetchRetry(url, tries - 1); });
    });
}

// Sirf dashboard ki apni GET files sambhalo. API, doosri website aur
// POST waghera ko bilkul na chhero.
self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/dashboard/') !== 0 && url.pathname !== '/dashboard') return;
  // API alag subdomain (api.mrinsurance.pk) par hai — cross-origin
  // honay ki wajah se oopar wali origin check se hi bahar hai.
  if (/\/(app-version\.json|sw\.js)$/.test(url.pathname)) return;
  // APK download ko kabhi na roko.
  if (/\.apk$/i.test(url.pathname)) return;

  var isPage = req.mode === 'navigate' ||
    /\/dashboard\/?$/.test(url.pathname) ||
    /\/dashboard\/index\.html$/.test(url.pathname);

  event.respondWith(
    fetchRetry(url.href, isPage ? 3 : 2)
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
        // Asal network fail: pehle cache, offline page sab se aakhir mein.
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
