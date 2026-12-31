// ============================================================================
// Mr Insurance Dashboard — standalone frontend (no build step, vanilla JS)
// ----------------------------------------------------------------------------
// SECURITY: this page contains NO client data. Everything loads from the API
// only after the owner logs in. The session token lives in localStorage
// (this tab only) and is cleared on logout or when the tab closes.
// The password is never stored here — it is typed on the login screen and
// checked once by the Worker (POST /api/login).
// ============================================================================
(function () {
  'use strict';

  // API LOCK (26 Dec 2026 paka hal): API website se bilkul alag hai.
  // Dashboard sirf api.mrinsurance.pk se data mangega — website
  // (GitHub Pages) par API call kabhi nahi jayegi, is liye website
  // deploy se API route toot hi nahi sakta. Koi doosra/backup route
  // nahi, saved purana route bhi nahi parha jata.
  var API_BASE = 'https://api.mrinsurance.pk';
  var API_BASES = [API_BASE];
  try { localStorage.removeItem('mi-api-base'); } catch (e) {}
  var OWNER_NAME = 'Ali Salman';
  var OWNER_PHONE = '0336-3598210'; // shown in every message so clients call back here
  var TOKEN_KEY = 'mi-dashboard-token';

  var state = { me: null, srs: [], clients: [], history: [], messages: [], conversations: [],
    threadMessages: [], threadMeta: null, threadHasMore: false, threadCache: {}, inboxSearch: '', inboxSearchOpen: false, inboxFilter: 'all', srAssignedSrId: null, srAssignments: null, dashboard: null, tab: 'aaj' };
  // state.me = { role: 'admin'|'sr', srId, srName, srPhone } — set at login.

  // ---------- pure helpers (also unit-tested in Node) ----------------------

  function normalizeWaNumber(phone) {
    var d = String(phone || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.indexOf('92') === 0 && d.length === 12) return d;      // already 92xxxxxxxxxx
    if (d.charAt(0) === '0' && d.length === 11) return '92' + d.slice(1);
    if (d.length === 10 && d.charAt(0) === '3') return '92' + d; // leading 0 dropped
    return d;
  }

  function waLink(phone, message) {
    var num = normalizeWaNumber(phone);
    if (!num || num.length < 11) return '';
    return 'https://wa.me/' + num + '?text=' + encodeURIComponent(message);
  }

  function fmtRs(amount) {
    return 'Rs ' + Number(amount || 0).toLocaleString('en-US');
  }

  function fmtDate(iso) {
    if (!iso) return '';
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var p = iso.split('-');
    return parseInt(p[2], 10) + ' ' + months[parseInt(p[1], 10) - 1] + ' ' + p[0];
  }

  function daysBetween(a, b) {
    var pa = a.split('-').map(Number), pb = b.split('-').map(Number);
    var da = Date.UTC(pa[0], pa[1] - 1, pa[2]);
    var db = Date.UTC(pb[0], pb[1] - 1, pb[2]);
    return Math.round((db - da) / 86400000);
  }

  function todayLocal() {
    var d = new Date();
    var y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function bucketFor(nextDueDate, today) {
    var d = daysBetween(today, nextDueDate);
    if (d < 0) return 'overdue';
    if (d === 0) return 'dueToday';
    if (d <= 7) return 'upcoming7';
    return 'later';
  }

  function freqLabel(f) {
    return { monthly: 'Monthly', quarterly: 'Quarterly', half_yearly: 'Half yearly', yearly: 'Yearly' }[f] || f;
  }

  // Reminder message. sender defaults to the owner (admin). When an SR sends
  // it, the message is signed with the SR's own name + number — the client
  // replies to the SR who serves them.
  function reminderMessage(c, sender) {
    sender = sender || { name: OWNER_NAME, phone: OWNER_PHONE, title: 'Sales Manager' };
    return 'Assalam-o-Alaikum ' + c.name + ', aap ki State Life policy ' +
      (c.policyNo || '') + ' ki premium ' + fmtRs(c.premiumAmount) + ' ' +
      fmtDate(c.nextDueDate) + ' ko due hai. Baraye meharbani waqt par ada karein. ' +
      '— ' + sender.name + ', ' + sender.title + ', State Life Insurance (' + sender.phone + ')';
  }

  function messageSender() {
    if (state.me && state.me.role === 'sr') {
      return { name: state.me.srName, phone: state.me.srPhone || OWNER_PHONE, title: 'Sales Representative' };
    }
    return { name: OWNER_NAME, phone: OWNER_PHONE, title: 'Sales Manager' };
  }

  function srAlertMessage(sr, c) {
    return 'Assalam-o-Alaikum ' + sr.name + ', aap ke client ' + c.name +
      ' (policy ' + (c.policyNo || '') + ') ki premium ' + fmtRs(c.premiumAmount) +
      ' ' + fmtDate(c.nextDueDate) + ' ko due hai. Baraye meharbani client ko yaad dila dein. — ' + OWNER_NAME;
  }

  function srBulkAlertMessage(sr, clients) {
    var lines = clients.map(function (c, i) {
      return (i + 1) + '. ' + c.name + ' — policy ' + (c.policyNo || '') +
        ', ' + fmtRs(c.premiumAmount) + ', due ' + fmtDate(c.nextDueDate);
    });
    return 'Assalam-o-Alaikum ' + sr.name + ', aap ke ye clients premium due hain:\n' +
      lines.join('\n') + '\nBaraye meharbani in ko yaad dila dein. — ' + OWNER_NAME;
  }

  // ---------- DOM helpers ---------------------------------------------------

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }


  // Chat mein link clickable khule, mobile number par click ho to
  // WhatsApp khul jaye (Ali, 25 Dec 2026). Pehle esc, phir link —
  // koi ghalat code chat se nahi chal sakta.
  function waLinkify(text) {
    var s = esc(text);
    var re = /(https?:\/\/[^\s<]+|www\.[^\s<]+)|(\+?92[\s-]?3\d{2}[\s-]?\d{7}|03\d{2}[\s-]?\d{7})/g;
    s = s.replace(re, function (m, url, phone) {
      if (url) {
        var trail = '';
        var tm = url.match(/[.,;:!?)\]]+$/);
        if (tm) { trail = tm[0]; url = url.slice(0, -trail.length); }
        var href = /^www\./i.test(url) ? 'https://' + url : url;
        return '<a class="wa-link" href="' + href + '" target="_blank" rel="noopener">' + url + '</a>' + trail;
      }
      var digits = phone.replace(/\D/g, '');
      if (digits.indexOf('03') === 0) digits = '92' + digits.slice(1);
      return '<a class="wa-link wa-phone" href="https://wa.me/' + digits + '" target="_blank" rel="noopener" title="WhatsApp par kholein">' + phone + '</a>';
    });
    return s.replace(/\n/g, '<br>');
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3500);
  }

  // ---------- naya message: tez awaz (Ali, 22 Dec 2026) --------------------
  // Dashboard khula ho to har 15 second Inbox khud check hota hai.
  // Naya client (pehle kabhi message na aya ho) = 3 dafa tez awaz.
  // Purana client = 1 dafa. Mobile par vibration bhi.
  // Note: mobile browser awaz tabhi deta hai jab user aik dafa screen
  // tap kar chuka ho (login dabana hi kaafi hai), aur dashboard band /
  // screen lock ho to browser awaz nahi de sakta.
  var soundCtx = null;
  var inboxBaselineDone = false;
  var knownWaIds = {};
  var maxSeenIncomingId = 0;
  var inboxPollTimer = null;
  var inboxPollBusy = false;

  var speechUnlocked = false;
  function unlockSound() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        if (!soundCtx) soundCtx = new AC();
        if (soundCtx.state === 'suspended') soundCtx.resume();
      }
    } catch (e) { /* awaz na mile to dashboard phir bhi chale */ }
    // Mobile par bolne wali awaz (speechSynthesis) bhi pehle tap se
    // unlock karni parti hai, warna naya message aane par khamoshi
    // rehti hai (Ali, 23 Dec 2026: laptop bol raha tha, mobile nahi).
    try {
      if (window.speechSynthesis) {
        window.speechSynthesis.resume();
        if (!speechUnlocked) {
          speechUnlocked = true;
          var u0 = new SpeechSynthesisUtterance(' ');
          u0.volume = 0;
          window.speechSynthesis.speak(u0);
        }
      }
    } catch (e) {}
  }

  function speakAlert(text) {
    try {
      if (!window.speechSynthesis) return;
      window.speechSynthesis.resume();
      for (var vi = 0; vi < 2; vi++) {
        var u = new SpeechSynthesisUtterance(text);
        u.volume = 1; u.rate = 0.9; u.pitch = 1.1;
        window.speechSynthesis.speak(u);
      }
    } catch (e) {}
  }

  // Notification service worker se dikhayein — mobile Chrome mein
  // new Notification() chalta hi nahi (error deta hai), is liye
  // dashboard khula honay par bhi mobile par kuch nazar nahi aata tha.
  function showLocalNotification(title, body) {
    try {
      if (!window.Notification || Notification.permission !== 'granted') return;
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready.then(function (reg) {
          return reg.showNotification(title, {
            body: body, icon: 'logo.png', badge: 'logo.png',
            tag: 'mr-insurance-inbox', renotify: true,
            vibrate: [300, 150, 300, 150, 300], data: { url: '/dashboard/' }
          });
        }).catch(function () {});
      } else {
        new Notification(title, { body: body });
      }
    } catch (e) {}
  }

  function beepLoud(times) {
    unlockSound();
    try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch (e) {}
    if (navigator.vibrate) {
      try { navigator.vibrate(times > 1 ? [300, 150, 300, 150, 300] : [300]); } catch (e) {}
    }
    if (!soundCtx) return;
    try {
      var comp = soundCtx.createDynamicsCompressor();
      comp.connect(soundCtx.destination);
      var t0 = soundCtx.currentTime + 0.02;
      for (var i = 0; i < times; i++) {
        var start = t0 + i * 0.55;
        [1046, 1568].forEach(function (freq, j) {
          var osc = soundCtx.createOscillator();
          var gain = soundCtx.createGain();
          osc.type = 'triangle';
          osc.frequency.value = freq;
          var s = start + j * 0.22;
          gain.gain.setValueAtTime(0.0001, s);
          gain.gain.exponentialRampToValueAtTime(0.95, s + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.0001, s + 0.21);
          osc.connect(gain); gain.connect(comp);
          osc.start(s); osc.stop(s + 0.23);
        });
      }
    } catch (e) { /* ignore */ }
  }

  // Call ghanti (29 Dec 2026): SR dashboard khula ho to push aane
  // par service worker yahan khabar deta hai — ghanti + bolne wali
  // awaz 'Ali Salman ki call hai'.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (e) {
      var d = e.data || {};
      if (d.kind !== 'call') return;
      beepLoud(5);
      speakAlert('Ali Salman ki call hai');
      toast('Ali Salman ki call hai — notification dabakar jud jayein.');
    });
  }

  function resetInboxSoundState() {
    inboxBaselineDone = false;
    knownWaIds = {};
    maxSeenIncomingId = 0;
  }

  // Returns true jab waqai naya incoming message aya ho.
  function checkNewIncoming(messages) {
    // List ab conversations ki hai: har chat ke saath us ke aakhri
    // incoming message ki id (lastIncomingId) aati hai, taake auto-
    // jawab ke peeche chhupa naya message bhi pakra jaye.
    var fresh = [];
    var isNewClient = false;
    function incomingId(m) {
      return Number(m.lastIncomingId || (m.direction === 'in' ? m.id : 0)) || 0;
    }
    (messages || []).forEach(function (m) {
      if (incomingId(m) > maxSeenIncomingId && inboxBaselineDone) {
        fresh.push(m);
        if (!knownWaIds[m.waId]) isNewClient = true;
      }
    });
    (messages || []).forEach(function (m) {
      if (m.waId) knownWaIds[m.waId] = true;
      if (incomingId(m) > maxSeenIncomingId) maxSeenIncomingId = incomingId(m);
    });
    if (!inboxBaselineDone) { inboxBaselineDone = true; return false; }
    if (!fresh.length) return false;
    beepLoud(isNewClient ? 3 : 1);
    speakAlert(isNewClient ? 'New client message' : 'Old client message');
    toast(isNewClient ? 'Naya client! Inbox mein naya message aya hai.' : 'Inbox mein naya message aya hai.');
    showLocalNotification(isNewClient ? 'New client message' : 'Old client message',
      'Dashboard Inbox mein naya message aya hai.');
    return true;
  }

  function userBusyInInbox() {
    // Jawab likhte / file lagaye / select karte waqt screen dobara na
    // banayein — likha hua aur focus mehfooz rahe. Awaz phir bhi bajegi.
    var ae = document.activeElement;
    if (ae && ae.id === 'wa-composer-text') return true;
    if (state.inboxFile) return true;
    var attachMenu = $('wa-attach-menu');
    if (attachMenu && !attachMenu.hidden) return true;
    var msgMenu = $('wa-msg-menu');
    if (msgMenu && !msgMenu.hidden) return true;
    if (typeof waRecorder !== 'undefined' && waRecorder) return true;
    if (typeof waNativeRecording !== 'undefined' && waNativeRecording) return true;
    var playing = document.querySelectorAll('video, audio');
    for (var pi = 0; pi < playing.length; pi++) if (!playing[pi].paused) return true;
    if (state.inboxSelectMode && document.querySelector('.inbox-check:checked')) return true;
    return false;
  }

  // Poll halka (Ali, 25 Dec 2026): kuch badla hi na ho to screen
  // dobara na bane — yehi hilne/ajeeb lagne ki bari wajah thi.
  var lastConvSig = '';
  var lastConvSigById = {};
  // D1 fix v31v: poll sirf naye message (sinceId), poori list nahi.
  var lastMaxMsgId = 0;
  var lastFullInboxAt = 0;
  function noteMaxMsgId(convs) {
    (convs || []).forEach(function (c) {
      if (Number(c.id) > lastMaxMsgId) lastMaxMsgId = Number(c.id);
    });
  }
  function mergeConversations(changed) {
    var byId = {};
    state.conversations.forEach(function (c) { byId[c.waId] = c; });
    (changed || []).forEach(function (c) { byId[c.waId] = c; });
    return Object.keys(byId).map(function (k) { return byId[k]; })
      .sort(function (a, b) { return Number(b.id) - Number(a.id); });
  }
  function convSig(c) {
    return [c.waId, c.id, c.messageCount, c.unreadCount, c.blocked ? 1 : 0,
      c.assignedSrId || '', c.status || '', c.clientName || c.name || '',
      c.lastIncomingAt || ''].join('|');
  }
  function convsSignature(convs) { return (convs || []).map(convSig).join(';'); }

  async function pollInbox() {
    if (inboxPollBusy || !getToken()) return;
    inboxPollBusy = true;
    try {
      // Har 5 minute aik full check (assign/block/read doosri jagah se
      // badla ho to mil jaye), warna sirf sinceId ke baad ke naye.
      var full = !lastMaxMsgId || (Date.now() - lastFullInboxAt > 5 * 60 * 1000);
      var d = await api(full ? '/api/wa-messages'
        : '/api/wa-messages?sinceId=' + lastMaxMsgId + '&limit=30');
      var changedConvs = d.conversations || d.messages || [];
      var hadNew = checkNewIncoming(changedConvs);
      var convs = scopeConvs(full ? changedConvs : mergeConversations(scopeConvs(changedConvs)));
      if (full && !convs.length && state.conversations.length) convs = state.conversations;
      if (full) lastFullInboxAt = Date.now();
      noteMaxMsgId(changedConvs);
      if (d.maxId && Number(d.maxId) > lastMaxMsgId) lastMaxMsgId = Number(d.maxId);
      var sig = convsSignature(convs);
      var convChanged = sig !== lastConvSig;
      var openChanged = false;
      if (state.openThread) {
        var oc = null;
        convs.forEach(function (c) { if (c.waId === state.openThread) oc = c; });
        openChanged = !oc || lastConvSigById[state.openThread] !== convSig(oc);
      }
      lastConvSig = sig;
      lastConvSigById = {};
      convs.forEach(function (c) { lastConvSigById[c.waId] = convSig(c); });
      state.conversations = convs;
      state.messages = convs;
      if (convChanged) cacheSave('conversations', convs);
      var threadChanged = false;
      if (state.openThread && openChanged) threadChanged = await refreshOpenThread();
      if (!convChanged && !threadChanged && !hadNew) { inboxPollBusy = false; return; }
      // Jawab likhte / select karte waqt screen dobara na banayein,
      // warna likha hua jawab ur jayega. Awaz phir bhi bajegi.
      if ((hadNew || threadChanged || convChanged) && state.tab === 'inbox' && !userBusyInInbox()) renderInbox();
    } catch (e) { /* network hichki par khamoshi — agla check 15s baad */ }
    inboxPollBusy = false;
  }

  function startInboxPolling() {
    if (inboxPollTimer) return;
    pollInbox();
    var pollTick = 0;
    inboxPollTimer = setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      pollTick++;
      // D1 fix v31v + v34n halka: Inbox par har 30s sirf naye
      // message, doosre tab par har 90s. Push foran aati hai.
      if (state.tab !== 'inbox' && pollTick % 3 !== 0) return;
      pollInbox();
    }, 30000);
    window.addEventListener('online', pollInbox);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') pollInbox();
    });
  }

  // ---------- API -----------------------------------------------------------

  function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }

  // Network hichki par khud dobara koshish (Ali, 24 Dec 2026): 'Failed
  // to fetch' dikhna hi nahi chahiye. GET 4 koshish, login/POST 2
  // (message dobara bhejne ka khatra na ho is liye send par retry nahi).
  function sleepMs(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function fetchRetry(url, opts, tries, timeoutMs) {
    var lastErr = null;
    for (var i = 0; i < tries; i++) {
      try {
        var ctl = ('AbortController' in window) ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeoutMs || 8000) : null;
        var o = Object.assign({}, opts, ctl ? { signal: ctl.signal } : {});
        var res = await fetch(url, o);
        if (timer) clearTimeout(timer);
        if (res.status >= 502 && i < tries - 1) { await sleepMs(600 * Math.pow(2, i)); continue; }
        return res;
      } catch (e) {
        lastErr = e;
        if (i < tries - 1) await sleepMs(600 * Math.pow(2, i));
      }
    }
    throw lastErr || new Error('Network masla hai — thodi dair baad dobara koshish karein.');
  }

  // Har base par koshish: network fail ya HTML 404 (route abhi nahi
  // laga) ho to agla base. POST par fallback sirf ijazat ho to
  // (message dobara bhejne ka khatra na ho).
  async function fetchApi(path, opts, tries, allowFallback, timeoutMs) {
    var bases = [API_BASE].concat(API_BASES.filter(function (b) { return b !== API_BASE; }));
    if (!allowFallback) bases = bases.slice(0, 1);
    var lastErr = null;
    for (var i = 0; i < bases.length; i++) {
      try {
        var res = await fetchRetry(bases[i] + path, opts, tries, timeoutMs);
        var ct = (res.headers.get('content-type') || '');
        // 405 hamesha band route hai (26 Dec 2026 voice fail): GitHub
        // Pages 405 bina content-type ke deta hai, is liye purani
        // text/html wali shart par voice wahin ruk jata tha. Worker
        // api POST par 405 kabhi nahi deta, to doosra route try
        // karne se message dobara nahi jata — pehla route worker
        // tak gaya hi nahi tha.
        if (res.status === 405 || (res.status === 404 && ct.indexOf('text/html') !== -1)) {
          // Band route ka jawab kabhi screen par nahi — agla route,
          // warna saaf network message (404 toast nahi).
          lastErr = new Error('Network masla hai — thodi dair baad dobara koshish karein.');
          continue;
        }
        if (API_BASE !== bases[i]) {
          API_BASE = bases[i];
          try { localStorage.setItem('mi-api-base', API_BASE); } catch (e) {}
        }
        return res;
      } catch (e) { lastErr = e; }
    }
    throw new Error('Network masla hai — thodi dair baad dobara koshish karein.');
  }

  function isNetworkErr(e) {
    return !!(e && /Network masla|Failed to fetch|Load failed/i.test(e.message || ''));
  }
  async function api(path, options) {
    options = options || {};
    var headers = {};
    if (options.body) headers['Content-Type'] = 'application/json';
    var token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    var method = options.method || 'GET';
    var res = await fetchApi(path, {
      method: method,
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    }, options.tries || (method === 'GET' ? 3 : 1), true, options.timeoutMs); // GET: api route par 3 koshish
    if (res.status === 401) { showLogin('Session khatam ho gaya — dobara login karein.'); throw new Error('unauthorized'); }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
    return data;
  }

  async function apiLogin(code) {
    // Login dono route par try karein (25 Dec 2026 raat): pehla route
    // 401 de to doosra bhi check ho — agar aik route purane worker par
    // ho to sahi code wahan rukta nahi. Code ki shaklein (Urdu adad,
    // space, quotes) yahin bhi aik kar dein.
    code = String(code || '').replace(/[\u200b-\u200d\ufeff]/g, '').trim()
      .replace(/^["']|["']$/g, '').trim()
      .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, function (d) {
        var c = d.charCodeAt(0);
        return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
      });
    var bases = [API_BASE].concat(API_BASES.filter(function (b) { return b !== API_BASE; }));
    var lastData = {}, lastStatus = 0, lastErr = null;
    for (var i = 0; i < bases.length; i++) {
      try {
        var res = await fetchRetry(bases[i] + '/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: code }),
        }, 3, 30000); // login slow network par bhi 'Network masla' na de (29 Dec 2026 raat)
        var data = await res.json().catch(function () { return {}; });
        if (res.ok) {
          if (API_BASE !== bases[i]) {
            API_BASE = bases[i];
            try { localStorage.setItem('mi-api-base', API_BASE); } catch (e) {}
          }
          return data;
        }
        lastData = data; lastStatus = res.status;
        // 405/404/5xx par rukna nahi (26 Dec 2026 Samreen): pehla
        // route GitHub Pages par gir jaye to doosra route lazmi try ho.
      } catch (e) { lastErr = e; }
    }
    if (lastErr && !lastStatus) throw lastErr;
    var msg = lastData.error || ('Login failed (' + lastStatus + ')');
    if (typeof lastData.adminCodeLen === 'number') {
      msg += ' Server par admin code ' + lastData.adminCodeLen + ' harf ka set hai, aap ne ' +
        (typeof lastData.typedLen === 'number' ? lastData.typedLen : code.length) + ' harf likhe.';
    }
    throw new Error(msg);
  }

  // ---------- login gate ----------------------------------------------------

  function showLogin(message) {
    resetInboxSoundState();
    localStorage.removeItem(TOKEN_KEY);
    $('app').hidden = true;
    $('login-screen').hidden = false;
    $('login-screen').style.display = '';
    window.scrollTo(0, 0);
    var err = $('login-error');
    if (message) { err.textContent = message; err.hidden = false; }
    else { err.hidden = true; }
    $('login-password').value = '';
    $('login-password').type = 'password';
    $('toggle-password').closest('.password-field').classList.remove('show');
    $('toggle-password').setAttribute('aria-label', 'Password dikhayein');
    $('login-password').focus();
  }


  // ---------- Web Push (dashboard band ho tab bhi notification) ----------
  var VAPID_PUBLIC_KEY = 'BMDDDh9K7jKNy17ZRY6sMF_b67ZeI2DlaRaK5N7KOaZVb_F2Rk9RRPlqoGNg-kAOJrC1EIPBel74bObmzmB4KTQ';
  var pushSetupDone = false;
  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - base64String.length % 4) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }
  var pushError = '';
  // Android Chrome (app nahi): browser notification normal tune bajati
  // hai aur app ki awaz se takrati hai — hamesha band rakho, app use karo.
  function isAndroidChrome() {
    return /Android/i.test(navigator.userAgent) && !window.MrInsuranceApp;
  }
  function updatePushButton() {
    var btn = $('push-btn'), st = $('push-status');
    var on = pushSupported() && Notification.permission === 'granted' && pushSetupDone;
    // v34o: permission hamesha ke liye mana ho to button dabane se
    // kuch nahi hota tha aur bara button oopar atka rehta tha.
    // Ab button sirf tab dikhe jab asal mein ON ho sakay.
    if (btn) btn.hidden = on || isAndroidChrome() ||
      (pushSupported() && Notification.permission === 'denied');
    if (!st) return;
    if (window.MrInsuranceApp) {
      var bridgeStatus = '';
      try { bridgeStatus = window.MrInsuranceApp.getFcmStatus ? String(window.MrInsuranceApp.getFcmStatus()) : ''; } catch (e) {}
      if (serverPushStatus && serverPushStatus.fcmTokens > 0) {
        st.textContent = 'Awaz notification: ON hai ✓ — app token server par hai, band app par bhi awaz aayegi.';
      } else if (bridgeStatus === 'on') {
        st.textContent = 'Awaz notification: app se token gaya hai, server par check ho raha hai…';
      } else {
        st.textContent = 'Awaz notification: token server par NAHI gaya — internet ON karke app band karke dobara kholein.';
      }
      if (btn) btn.hidden = true;
      return;
    }
    if (isAndroidChrome()) {
      st.textContent = 'Ye browser hai, app nahi — browser notification band hai. ' +
        (serverPushStatus
          ? (serverPushStatus.fcmTokens > 0
            ? 'App token server par hai ✓, awaz app se aayegi.'
            : 'App token server par NAHI hai — Mr Insurance app khol kar login karein.')
          : 'Awaz ke liye Mr Insurance app kholein.');
      return;
    }
    if (!pushSupported()) {
      st.textContent = 'Notification: is browser mein nahi chalti — dashboard ko Home Screen par add karke icon se kholein.';
    } else if (Notification.permission === 'denied') {
      st.textContent = 'Notification: OFF hai — browser ki site settings mein notification Allow karein.';
    } else if (on) {
      st.textContent = 'Notification: ON hai';
    } else if (pushError) {
      st.textContent = 'Notification: OFF hai — ' + pushError;
    } else if (Notification.permission === 'granted') {
      st.textContent = 'Notification: Allow hai, lekin ON nahi hua — "Notification ON karein" dabayein.';
    } else {
      st.textContent = 'Notification: OFF hai';
    }
  }
  async function subscribePush() {
    var reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    if (reg.update) reg.update().catch(function () {});
    // v34o: serviceWorker.ready kabhi atak jaye to button hamesha
    // ke liye ruk jata tha — 8 second baad wazeh error do.
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(function (_, reject) {
        setTimeout(function () { reject(new Error('der lag gayi, page refresh karke dobara dabayein.')); }, 8000);
      })
    ]);
    var sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }
    var res = await api('/api/push-subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
    if (res && res.pushReady === false) {
      throw new Error('server par notification ki setting (secret) nahi lagi, is liye bell nahi bajegi.');
    }
    pushSetupDone = true;
    pushError = '';
    updatePushButton();
    return true;
  }
  // Login ke baad: permission mili hui ho to khud subscribe; pehli dafa
  // login par permission mangi jati hai; session resume par sirf button
  // dikhta hai taake bina tap ke popup na aaye.
  // Har login / session resume / app wapas khulne par dobara subscribe
  // karein — mobile par subscription kabhi kabhi purani ho jati hai ya
  // pehli dafa save hi nahi hoti, aur phir notification aati hi nahi.
  // Diagnostic: app token server par hai ya nahi — header mein saaf
  // likha aaye taake screenshot se pakka pata chale (24 Dec raat).
  var serverPushStatus = null;
  async function checkPushStatus() {
    if (!getToken()) return;
    try {
      serverPushStatus = await api('/api/push-status');
    } catch (e) { serverPushStatus = null; }
    updatePushButton();
  }
  async function setupPush(askPermission) {
    if (isAndroidChrome()) {
      // Purani browser/PWA subscription khud khatam — normal tune band.
      try { await removePush(); } catch (e) {}
      checkPushStatus();
      updatePushButton(); return;
    }
    checkPushStatus();
    if (!pushSupported() || !getToken()) { updatePushButton(); return; }
    try {
      if (Notification.permission === 'default' && askPermission) {
        await Notification.requestPermission();
      }
      if (Notification.permission === 'granted') {
        await subscribePush();
      }
    } catch (e) {
      pushSetupDone = false;
      if (isNetworkErr(e)) {
        // Network hichki par header/toast nahi — peeche khud retry.
        pushError = '';
        setTimeout(function () { if (getToken()) setupPush(false); }, 30000);
      } else {
        pushError = e.message || 'ON nahi hua.';
        if (e.message !== 'unauthorized') toast('Notification ON nahi hua: ' + pushError);
      }
    }
    updatePushButton();
  }

  // "Awaz test karein": awaz + bolna + notification + server se push,
  // sab aik tap par check ho jata hai, natija saaf likha aata hai.
  async function testSoundAndPush() {
    unlockSound();
    beepLoud(1);
    speakAlert('New client message');
    showLocalNotification('New client message', 'Ye test notification hai.');
    if (!getToken()) return;
    try {
      var r = await api('/api/push-test', { method: 'POST', body: {} });
      if (!r.subscriptions) {
        toast('Awaz test ho gaya. Notification abhi ON nahi hai — pehle "Notification ON karein" dabayein.');
      } else if (r.sent > 0) {
        toast('Test notification bhej di (' + r.sent + ' device). Dashboard band karke bhi aani chahiye.');
      } else {
        toast('Test notification nahi gayi (fail: ' + (r.failed || 0) + '). ' +
          (r.pushReady === false ? 'Server par secret nahi laga.' : 'Notification dobara ON karke dekhein.'));
      }
    } catch (e) {
      if (e.message !== 'unauthorized') toast('Push test nahi hua: ' + e.message);
    }
  }
  async function removePush() {
    try {
      if (!pushSupported()) return;
      var reg = await navigator.serviceWorker.getRegistration();
      var sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        try { await api('/api/push-unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }); } catch (e) {}
        await sub.unsubscribe();
      }
    } catch (e) {}
    pushSetupDone = false;
    pushError = '';
    updatePushButton();
  }

  var permAskedAtStart = false;
  // v34q/v34r: mic band ho to dashboard par wazeh laal button —
  // dabate hi asal Allow dialog / Settings khule. Granted ho to
  // kuch nahi. v34r ASAL KAMI: banner sirf pehli showApp par
  // check hota tha — app resume honay par page reload nahi hota,
  // is liye banner aata hi nahi tha aur mic band reh jata tha.
  // Ab har showApp, har visibility/focus aur har 15 second check.
  function micBanner() {
    // v34s (Ali 30 Dec 15:41): apna laal/sabz button beech mein
    // NAHI. App khulte hi seedha Android ka asal Allow dialog
    // aata hai (showApp), aur call Receive par bhi seedha wahi
    // aata hai. Purana banner kahin atka ho to hata do, naya
    // kabhi na banao.
    try {
      var old = document.getElementById('mi-mic-banner');
      if (old) old.remove();
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') micBanner();
  });
  window.addEventListener('focus', micBanner);
  setInterval(micBanner, 15000);
  function showApp() {
    if (!permAskedAtStart) {
      permAskedAtStart = true;
      setTimeout(function () {
        try { if (window.MrInsuranceApp && MrInsuranceApp.requestCallPermissions) MrInsuranceApp.requestCallPermissions(); } catch (e) {}
        micBanner();
      }, 600);
    } else {
      setTimeout(micBanner, 300);
    }
    $('login-screen').hidden = true;
    // Inline hide: works even if the browser still holds an old styles.css
    // in cache (its display:flex used to override the [hidden] attribute).
    $('login-screen').style.display = 'none';
    $('app').hidden = false;
    window.scrollTo(0, 0);
  }

  async function tryResumeSession() {
    if (!API_BASES.length) {
      showLogin('API abhi set nahi hai — config.js mein Worker URL daalein (deploy guide dekhein).');
      return;
    }
    if (!getToken()) { showLogin(); return; }
    // Speed (Ali, 25 Dec 2026 raat): cache wala data ho to app
    // FORAN khule, fresh data peeche se aaye — pehle poora loadAll
    // khatam honay tak screen ruki rehti thi, yehi der thi.
    if (cacheLoad('dashboard') && cacheLoad('clients')) showApp();
    try {
      await loadAll();
      showApp();
      // v34p (Ali 30 Dec): app start par hi notification+mic+camera
      // Allow mang lo (app ke asal dialog se), call ke waqt koi
      // Allow screen na aaye. APK nahi badla, purana bridge hai.
      setTimeout(function () {
        // v34s: Allow dialog app khulte showApp mein aik dafa
        // seedha aa chuka hai — yahan dobara mangne se wohi
        // dialog doosri dafa khul jata tha.
        setupPush(false);
      }, 800);
    } catch (e) {
      if (e.message !== 'unauthorized' &&
          !(isNetworkErr(e) && cacheLoad('dashboard') && cacheLoad('clients'))) toast(e.message);
    }
  }

  // ---------- data loading --------------------------------------------------

  // Cache-first (Ali, 24 Dec 2026): app khulte hi purana data foran
  // nazar aaye, fresh data peeche se aa kar update ho jaye — rukna nahi.
  // v34b: cache har login ka alag — admin ki chat list SR login par
  // kabhi nazar na aaye (Mehvish inbox mein sab message, 29 Dec 2026).
  function cacheOwner() {
    var me = state.me || {};
    return (me.role || 'admin') + ':' + (me.srId || '');
  }
  function cacheClearAll() {
    try {
      var kill = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && (k.indexOf('mi-cache-') === 0 || k.indexOf('mi-thread-') === 0)) kill.push(k);
      }
      kill.forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) {}
    state.conversations = []; state.messages = [];
    lastConvSig = ''; lastConvSigById = {}; lastMaxMsgId = 0; lastFullInboxAt = 0;
  }
  function cacheSave(key, val) {
    try {
      localStorage.setItem('mi-cache-owner', cacheOwner());
      localStorage.setItem('mi-cache-' + key, JSON.stringify(val));
    } catch (e) {}
  }
  function cacheLoad(key) {
    try {
      if (localStorage.getItem('mi-cache-owner') !== cacheOwner()) return null;
      return JSON.parse(localStorage.getItem('mi-cache-' + key) || 'null');
    } catch (e) { return null; }
  }
  // SR ko sirf apni assigned lead / apne client ki chat — server filter
  // ke saath ye doosri hifazat hai, purani list kabhi na dikhe.
  function scopeConvs(convs) {
    var me = state.me || {};
    if (me.role !== 'sr' || !me.srId) return convs || [];
    return (convs || []).filter(function (c) {
      return Number(c.srId) === Number(me.srId) ||
        Number(c.assignedSrId) === Number(me.srId);
    });
  }

  // Chat cache save (26 Dec 2026 network fix): refresh ke baad bhi
  // khuli chat foran nazar aaye, fresh peeche se aaye. Sirf aakhri
  // 30 asal message save hote hain, aarzi (optimistic) nahi.
  function threadCacheSave(waId) {
    try {
      var c = state.threadCache[waId]; if (!c) return;
      var msgs = (c.messages || []).filter(function (m) { return !isOptimisticWa(m); }).slice(-30);
      localStorage.setItem('mi-thread-' + waId, JSON.stringify(
        { messages: msgs, hasMore: !!c.hasMore, meta: c.meta || null }));
    } catch (e) {}
  }
  function threadCacheLoad(waId) {
    try { return JSON.parse(localStorage.getItem('mi-thread-' + waId) || 'null'); }
    catch (e) { return null; }
  }

  async function loadAll() {
    var cachedDash = cacheLoad('dashboard'), cachedClients = cacheLoad('clients');
    var cachedConvs = cacheLoad('conversations');
    if (cachedDash && cachedClients) {
      state.dashboard = cachedDash;
      state.me = cachedDash.me || state.me; window.__miMe = state.me;
      state.srs = cachedDash.srs || [];
      state.clients = cachedClients;
      if (cachedConvs) { state.conversations = cachedConvs; state.messages = cachedConvs; }
      try { fillSrSelects(); applyRoleUI(); render(); } catch (e) {}
    }
    startInboxPolling();
    // Network masla fix (26 Dec 2026): dashboard/clients mein se aik
    // fail ho to doosra phir bhi lag jaye; dono fail hon aur cache
    // wala data screen par ho to toast nahi — peeche khud dobara
    // koshish hogi. Cache na ho to error waisa hi upar jayega.
    var settle = function (pr) {
      return pr.then(function (v) { return { ok: true, v: v }; },
        function (e) { return { ok: false, e: e }; });
    };
    var both = await Promise.all([settle(api('/api/dashboard')), settle(api('/api/clients'))]);
    var dashR = both[0], clR = both[1];
    if (!dashR.ok && dashR.e && dashR.e.message === 'unauthorized') throw dashR.e;
    if (!clR.ok && clR.e && clR.e.message === 'unauthorized') throw clR.e;
    if (!dashR.ok && !clR.ok) {
      if (cachedDash && cachedClients) { scheduleLoadRetry(); return false; }
      throw (dashR.e || clR.e);
    }
    if (dashR.ok && clR.ok) loadRetryCount = 0;
    if (dashR.ok) {
      state.dashboard = dashR.v;
      state.me = dashR.v.me || null;
      state.srs = dashR.v.srs;
      cacheSave('dashboard', dashR.v);
    }
    if (clR.ok) {
      state.clients = clR.v.clients;
      cacheSave('clients', clR.v.clients);
    }
    fillSrSelects();
    applyRoleUI();
    render();
    if (!dashR.ok || !clR.ok) scheduleLoadRetry();
    return true;
  }
  var loadRetryTimer = null, loadRetryCount = 0;
  function scheduleLoadRetry() {
    if (loadRetryTimer || loadRetryCount >= 10) return;
    loadRetryCount++;
    loadRetryTimer = setTimeout(function () {
      loadRetryTimer = null;
      if (getToken()) loadAll().catch(function () {});
    }, 20000);
  }

  // Role-based view: an SR sees only their own clients, no SR Team tab, no
  // SR filter, no SR picker in the client form, and no "SR ko Batayein".
  // (The server enforces the same limits — this only changes the display.)
  function isSr() { return !!(state.me && state.me.role === 'sr'); }

  function applyRoleUI() {
    var sr = isSr();
    var teamTab = document.querySelector('[data-tab="team"]');
    if (teamTab) teamTab.hidden = sr;
    var teamPanel = $('tab-team');
    if (teamPanel && sr) teamPanel.hidden = true;
    // The Inbox tab stays visible for SRs: the server only sends them
    // their own clients' messages.
    $('client-sr-filter').hidden = sr;
    $('f-sr-row').hidden = sr;
    var roleEl = $('header-role');
    if (sr) {
      roleEl.textContent = 'SR: ' + state.me.srName + ' — sirf aap ke apne clients dikhaye ja rahe hain';
      if (state.tab === 'team') switchTab('aaj');
    } else if (state.me && state.me.role === 'am') {
      roleEl.textContent = 'Area Manager — ' + state.me.srName + ' (sab SRs, sab clients)';
    } else {
      roleEl.textContent = 'Admin — Ali Salman (sab SRs, sab clients)';
    }
  }

  async function loadHistory() {
    var h = await api('/api/history?limit=30');
    state.history = h.history;
    renderHistory();
  }

  async function loadInbox() {
    // Cache-first: purani chat list foran nazar aaye, fresh peeche se.
    if (state.conversations.length && state.tab === 'inbox') renderInbox();
    var d = await api('/api/wa-messages');
    var convs = scopeConvs(d.conversations || d.messages || []);
    // v33v: mobile par inbox khali na ho — server se khali jawab aaye
    // aur purani list maujood ho to purani hi rakho, peeche dobara
    // koshish hogi (poll). Data server par mehfooz hai.
    if (!convs.length && state.conversations.length) {
      var cached = cacheLoad('conversations');
      if (cached && cached.length) { state.conversations = cached; state.messages = cached; }
      if (state.tab === 'inbox') renderInbox();
      setTimeout(function () { pollInbox(); }, 3000);
      return;
    }
    var sig = convsSignature(convs);
    var changed = sig !== lastConvSig;
    lastConvSig = sig;
    lastConvSigById = {};
    convs.forEach(function (c) { lastConvSigById[c.waId] = convSig(c); });
    state.conversations = convs;
    state.messages = convs;
    lastFullInboxAt = Date.now();
    noteMaxMsgId(convs);
    if (changed) cacheSave('conversations', convs);
    checkNewIncoming(convs);
    var threadChanged = false;
    if (state.openThread) threadChanged = await refreshOpenThread();
    if (changed || threadChanged || !state.conversations.length) renderInbox();
  }

  // Chat ki history page-page aati hai (aakhri 50 pehle, purane
  // "Purane message" button se) — kul koi limit nahi, purani chat
  // kabhi ghayab nahi hogi (Ali, 24 Dec 2026).

  // Optimistic UI / Instant Send (Ali, 26 Dec 2026): Send dabate hi
  // apna message screen par aa jaye, server ka kaam peeche chale.
  // Sirf yehi tabdeeli hai — D1, zaban, voice, Queue aur design
  // bilkul waisay hi hain. Server wali asal copy aate hi ye aarzi
  // bubble us se badal jata hai, duplicate nahi banta.
  var waOptimisticSeq = 0;
  function isOptimisticWa(m) { return !!(m && m.optimistic); }
  function optimisticMatches(temp, real) {
    if (!isOptimisticWa(temp) || !real || real.direction !== 'out') return false;
    if (String(temp.type || 'text') !== String(real.type || 'text')) return false;
    if (String(temp.body || '').trim() !== String(real.body || '').trim()) return false;
    if (temp.type !== 'audio' && temp.mediaName && real.mediaName &&
        String(temp.mediaName) !== String(real.mediaName)) return false;
    var tt = Date.parse(temp.createdAt || ''), rt = Date.parse(real.createdAt || '');
    if (tt && rt && (rt < tt - 2 * 60 * 1000 || rt > tt + 10 * 60 * 1000)) return false;
    return true;
  }
  function releaseOptimisticMedia(temp) {
    if (!temp || !temp.localMediaUrl) return;
    if (typeof waMediaUrls !== 'undefined' && waMediaUrls[temp.id] === temp.localMediaUrl) {
      delete waMediaUrls[temp.id];
    }
    try { URL.revokeObjectURL(temp.localMediaUrl); } catch (e) {}
    temp.localMediaUrl = '';
  }
  function removeOptimisticWa(temp) {
    if (!temp) return;
    state.threadMessages = state.threadMessages.filter(function (m) { return m.id !== temp.id; });
    var cached = temp.waId && state.threadCache[temp.waId];
    if (cached && cached.messages) {
      cached.messages = cached.messages.filter(function (m) { return m.id !== temp.id; });
    }
    releaseOptimisticMedia(temp);
  }
  function addOptimisticWa(to, fields) {
    waOptimisticSeq = (waOptimisticSeq + 1) % 1000;
    var temp = Object.assign({
      id: Date.now() * 1000 + waOptimisticSeq,
      waId: to, name: '', body: '', type: 'text', direction: 'out',
      createdAt: new Date().toISOString(), status: 'sending', optimistic: true,
    }, fields || {});
    if (fields && fields.localBlob) {
      try {
        temp.localMediaUrl = URL.createObjectURL(fields.localBlob);
        temp.mediaId = temp.id;
        if (typeof waMediaUrls !== 'undefined') waMediaUrls[temp.id] = temp.localMediaUrl;
      } catch (e) {}
      delete temp.localBlob;
    }
    if (state.openThread === to) {
      state.threadMessages = waSortAsc(state.threadMessages.concat([temp]));
      state.threadCache[to] = { messages: state.threadMessages,
        hasMore: state.threadHasMore, meta: state.threadMeta };
      state.waStickBottom = true;
      state.inboxScrollBottom = true;
      renderInbox();
    } else if (state.threadCache[to] && state.threadCache[to].messages) {
      state.threadCache[to].messages = waSortAsc(state.threadCache[to].messages.concat([temp]));
    }
    return temp;
  }
  function markOptimisticSent(temp) {
    if (!temp) return;
    temp.status = 'sent';
    if (state.openThread === temp.waId && !userBusyInInbox()) renderInbox();
  }
  function markOptimisticFailed(temp, err) {
    if (!temp) return;
    temp.status = 'failed';
    temp.statusError = err && err.message && err.message !== 'unauthorized' ? err.message : '';
    if (state.openThread === temp.waId) renderInbox();
  }

  function mergeThreadMessages(incoming) {
    var byId = {};
    state.threadMessages.forEach(function (m) { byId[m.id] = m; });
    var changed = false;
    (incoming || []).forEach(function (m) {
      if (!byId[m.id]) {
        // Server wali asal copy aa gayi: usi message ka aarzi bubble
        // hata dein taake aik hi message do dafa nazar na aaye.
        var temp = null;
        state.threadMessages.forEach(function (old) {
          if (!temp && optimisticMatches(old, m)) temp = old;
        });
        if (temp) { removeOptimisticWa(temp); delete byId[temp.id]; changed = true; }
      }
      if (!byId[m.id] || byId[m.id].status !== m.status || byId[m.id].body !== m.body) changed = true;
      byId[m.id] = m;
    });
    state.threadMessages = waSortAsc(Object.keys(byId).map(function (k) { return byId[k]; }));
    if (state.openThread) {
      state.threadCache[state.openThread] = { messages: state.threadMessages,
        hasMore: state.threadHasMore, meta: state.threadMeta };
    }
    return changed;
  }

  // Chat load fix (27 Dec 2026): aik hi chat ki request aik waqt
  // mein sirf aik chale. Pehle click, poll aur loadInbox teenon
  // aik saath wohi chat mang lete thay, requestein aapas mein
  // phans kar timeout ho jati theen aur 'Network masla' aa jata tha.
  var threadLoads = {};
  var threadLoadFailedWaId = '';
  function loadThread(waId) {
    if (threadLoads[waId]) return threadLoads[waId];
    var pr = loadThreadOnce(waId);
    threadLoads[waId] = pr;
    pr.then(function () { delete threadLoads[waId]; },
      function () { delete threadLoads[waId]; });
    return pr;
  }
  async function loadThreadOnce(waId) {
    var d = await api('/api/wa-messages/thread?waId=' + encodeURIComponent(waId) + '&limit=30',
      { timeoutMs: 20000, tries: 2 });
    if (state.openThread !== waId) return;
    var serverMessages = d.messages || [];
    var pending = state.threadMessages.filter(isOptimisticWa);
    if (!pending.length && state.threadCache[waId]) {
      pending = (state.threadCache[waId].messages || []).filter(isOptimisticWa);
    }
    pending = pending.filter(function (temp) {
      var matched = false;
      serverMessages.forEach(function (m) { if (!matched && optimisticMatches(temp, m)) matched = true; });
      if (matched) releaseOptimisticMedia(temp);
      return !matched;
    });
    state.threadMessages = waSortAsc(serverMessages.concat(pending));
    state.threadHasMore = !!d.hasMore;
    if (d.meta) state.threadMeta = d.meta;
    state.threadCache[waId] = { messages: state.threadMessages,
      hasMore: state.threadHasMore, meta: state.threadMeta };
    threadCacheSave(waId);
    if (threadLoadFailedWaId === waId) threadLoadFailedWaId = '';
    state.inboxScrollBottom = true;
    renderInbox();
  }

  // Khuli chat mein naye message laayein (poll / jawab bhejne ke baad).
  async function refreshOpenThread() {
    var waId = state.openThread;
    if (!waId) return false;
    var conv = null;
    state.conversations.forEach(function (c) { if (c.waId === waId) conv = c; });
    if (conv) state.threadMeta = conv;
    var realMessages = state.threadMessages.filter(function (m) { return !isOptimisticWa(m); });
    if (!realMessages.length) {
      if (threadLoads[waId]) return false;
      await loadThread(waId);
      return true;
    }
    var newest = realMessages[realMessages.length - 1].id;
    // D1 fix v31v: sirf newest ke BAAD ke naye message (afterId).
    // Tick status ke liye worker statusUpdates mein aakhri bheje hue
    // message ki halat bhejta hai — poori chat dobara nahi aati.
    var d = await api('/api/wa-messages/thread?waId=' + encodeURIComponent(waId) +
      '&afterId=' + encodeURIComponent(newest) + '&limit=30');
    if (d.statusUpdates && d.statusUpdates.length) {
      mergeThreadMessages(d.statusUpdates.map(function (u) {
        var old = null;
        state.threadMessages.forEach(function (m) { if (m.id === u.id) old = m; });
        return old ? Object.assign({}, old, { status: u.status, statusError: u.statusError }) : null;
      }).filter(Boolean));
    }
    if (state.openThread !== waId) return false;
    if (d.meta) state.threadMeta = d.meta;
    var changed = mergeThreadMessages(d.messages || []);
    var realAfter = state.threadMessages.filter(function (m) { return !isOptimisticWa(m); });
    var hasNewer = realAfter.length &&
      Number(realAfter[realAfter.length - 1].id) > Number(newest);
    // Naya message aaye to neeche le jayein, magar user purane parhne
    // oopar gaya ho to zabardasti na kheenchein (Ali, 25 Dec 2026).
    if (hasNewer && state.waStickBottom !== false) state.inboxScrollBottom = true;
    return changed;
  }

  async function loadOlderThread() {
    var waId = state.openThread;
    if (!waId || !state.threadMessages.length || state.threadLoadingOlder) return;
    state.threadLoadingOlder = true;
    var box = $('wa-messages');
    var oldHeight = box ? box.scrollHeight : 0;
    var oldTop = box ? box.scrollTop : 0;
    try {
      var realOld = state.threadMessages.filter(function (m) { return !isOptimisticWa(m); });
      if (!realOld.length) { state.threadLoadingOlder = false; return; }
      var oldest = realOld[0].id;
      var d = await api('/api/wa-messages/thread?waId=' + encodeURIComponent(waId) +
        '&beforeId=' + encodeURIComponent(oldest) + '&limit=30');
      if (state.openThread !== waId) return;
      mergeThreadMessages(d.messages || []);
      state.threadHasMore = !!d.hasMore;
      renderInbox();
      var nb = $('wa-messages');
      if (nb) { nb.style.scrollBehavior = 'auto'; nb.scrollTop = oldTop + (nb.scrollHeight - oldHeight); }
    } catch (e) {
      if (e.message !== 'unauthorized') toast(e.message);
    }
    state.threadLoadingOlder = false;
  }

  // ---------- Inbox: WhatsApp-style chat (Ali, 23 Dec 2026) -----------------
  // Contact list -> tap -> thread bubbles (aane wala left safed, jane wala
  // right hara), neeche aik saaf send bar: attach + likhne ki jagah + send.
  // Jawab/file API number se jata hai, SR ka apna number client ko nahi
  // milta. Delete/Select "Select" button ke peeche hai taake chat saaf rahe.

  function waClock(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(11, 16);
    var h = d.getHours(), ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + String(d.getMinutes()).padStart(2, '0') + ' ' + ap;
  }

  function waDayKey(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '').slice(0, 10);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  var WA_DIN = ['Itwar', 'Peer', 'Mangal', 'Budh', 'Jumerat', 'Jumma', 'Hafta'];
  var WA_MAH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function waFullDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return fmtDate(waDayKey(iso));
    return WA_DIN[d.getDay()] + ', ' + d.getDate() + ' ' + WA_MAH[d.getMonth()] + ' ' + d.getFullYear();
  }
  function waDayLabel(iso) {
    var key = waDayKey(iso), today = todayLocal();
    if (key === today) return 'Aaj — ' + waFullDate(iso);
    var y = new Date(); y.setDate(y.getDate() - 1);
    var yKey = y.getFullYear() + '-' + String(y.getMonth() + 1).padStart(2, '0') + '-' + String(y.getDate()).padStart(2, '0');
    if (key === yKey) return 'Kal — ' + waFullDate(iso);
    return waFullDate(iso);
  }
  // Har message ke neeche din, date aur waqt (Ali, 25 Dec 2026)
  function waStamp(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return waClock(iso);
    return WA_DIN[d.getDay()] + ' ' + d.getDate() + ' ' + WA_MAH[d.getMonth()] + ', ' + waClock(iso);
  }

  function waListTime(iso) {
    if (!iso) return '';
    var label = waDayLabel(iso);
    return label.indexOf('Aaj') === 0 ? waClock(iso) : label;
  }

  function waInitials(name) {
    var parts = String(name || '?').trim().split(/\s+/);
    var s = (parts[0] || '?').charAt(0);
    if (parts.length > 1) s += parts[parts.length - 1].charAt(0);
    return s.toUpperCase();
  }

  var WA_AVATAR_COLORS = ['#008069', '#0b2a5b', '#7c4dff', '#c2185b', '#e65100', '#00695c', '#455a64', '#6a1b9a'];
  function waAvatar(name, waId, cls) {
    var seed = String(waId || name || '');
    var n = 0;
    for (var i = 0; i < seed.length; i++) n += seed.charCodeAt(i);
    return '<span class="wa-avatar' + (cls ? ' ' + cls : '') + '" style="background:' +
      WA_AVATAR_COLORS[n % WA_AVATAR_COLORS.length] + '">' + esc(waInitials(name)) + '</span>';
  }

  // Har message par bhejne wale ka naam + tasveer (Ali, 25 Dec 2026 —
  // WhatsApp jaisa). Client ki tasveer hamare paas nahi hoti, is liye
  // naam ke haroof wala gol avatar; apni taraf Mr Insurance logo.
  function waSenderAvatar(sender, cls) {
    if (sender && sender.logo) {
      return '<img class="wa-avatar wa-avatar-logo' + (cls ? ' ' + cls : '') +
        '" src="logo.png?v=2" alt="Mr Insurance">';
    }
    return waAvatar(sender ? sender.name : '?', sender ? sender.waId : '', cls);
  }

  // Saaf SVG icons (Ali, 23 Dec 2026: pin kala/betuka lag raha tha —
  // WhatsApp Web jaisay professional stroke icons, emoji/glyph nahi).
  var WA_ICON = {
    clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.4 20.4 21.2 12.9c.8-.34.8-1.46 0-1.8L3.4 3.6c-.66-.28-1.4.2-1.4.92L2.01 9.1c0 .5.37.94.87 1L17 12 2.88 13.9c-.5.06-.87.5-.87 1L2 19.48c0 .72.74 1.2 1.4.92Z"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><polyline points="14 2 14 8 20 8"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72c0 .8.87 1.3 1.56.88l10.5-6.86a1.03 1.03 0 0 0 0-1.76L9.56 4.26A1.03 1.03 0 0 0 8 5.14Z"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
    open: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.5" y2="16.5"/></svg>'
  };

  // Media message ki saaf pehchan: [image] jaisi placeholder ya file naam.
  function waMediaLabel(m) {
    var map = { image: '📷 Tasveer', document: '📄 Document', audio: '🎤 Voice message',
      video: '🎥 Video', sticker: '🏷️ Sticker', location: '📍 Location', contacts: '👤 Contact' };
    if (map[m.type]) return map[m.type];
    var ph = /^\[(\w+)\]$/.exec(String(m.body || '').trim());
    if (ph && map[ph[1]]) return map[ph[1]];
    return '';
  }

  // Chat ki tartib hamesha message id (database mein daakhil honay ki
  // tartib) se rakhein — purana oopar, naya neeche, WhatsApp jaisa.
  // Server se aane wali list ki tartib par bharosa na karein; aik hi
  // second mein aaye messages bhi id se sahi tartib mein rehte hain
  // (Ali, 23 Dec 2026: pehle wala baad mein aa raha tha).
  function waSortAsc(msgs) {
    return (msgs || []).slice().sort(function (a, b) {
      var d = Number(a.id || 0) - Number(b.id || 0);
      if (d) return d;
      return String(a.createdAt || '') < String(b.createdAt || '') ? -1 : 1;
    });
  }

  // Tick ke rang (Ali, 24 Dec 2026): blue sirf tab jab client ne
  // message parh liya ho (status 'read'). Delivered/sent par grey,
  // fail par laal nishan. Purane message (status nahi) grey.
  function waTicks(m) {
    if (isOptimisticWa(m) && m.status === 'sending') return '<span class="wa-ticks">◷</span>';
    if (m.status === 'queued') return '<span class="wa-ticks">◷</span>';
    if (m.status === 'read') return '<span class="wa-ticks wa-ticks-read">✓✓</span>';
    if (m.status === 'failed') return '<span class="wa-ticks wa-ticks-failed">!</span>';
    if (m.status === 'sent') return '<span class="wa-ticks">✓</span>';
    return '<span class="wa-ticks">✓✓</span>';
  }

  function waPreview(m) {
    var text;
    if (m.type === 'location') {
      var locName = String(m.body || '').split('\n')[0].replace(/^📍\s*Location:?\s*/i, '').trim();
      text = '📍 ' + (locName || 'Location');
    } else if (m.type === 'reaction' || m.type === 'contacts') {
      text = String(m.body || '').split('\n')[0];
    } else {
      var media = waMediaLabel(m);
      text = media || String(m.body || '');
      if (media && m.body && !/^\[\w+\]$/.test(String(m.body).trim())) {
        var extra = String(m.body).replace(/\[(image|video|audio|document|sticker)\]/g, '').trim();
        if (extra) text = media + ' — ' + extra.split('\n')[0];
      }
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (text.length > 60) text = text.slice(0, 60) + '…';
    return (m.direction === 'out' ? '✓✓ ' : '') + text;
  }

  // Incoming media (sticker/tasveer/video/voice/document) worker se login
  // token ke saath aata hai, is liye seedha <img src> nahi lag sakta —
  // fetch karke blob URL banate hain aur cache kar lete hain taake dobara
  // render par media phir se load na ho.
  var waMediaUrls = {};

  // Voice player wiring (Ali, 25 Dec 13:10): metadata aate hi asal
  // duration dikhayein — pehle listener sirf play dabane par lagta
  // tha, is liye waqt 0:00 hi rehta tha. Ogg/opus mein duration
  // kabhi Infinity aata hai; aakhir tak seek karke asal waqt
  // maloom kar lete hain, phir wapas shuru par.
  function wireWaVoice(audio) {
    if (!audio || audio.dataset.wired) return;
    audio.dataset.wired = '1';
    var wrap = audio.closest('.wa-voice');
    var btn = wrap && wrap.querySelector('.wa-voice-play');
    var timeEl = wrap && wrap.querySelector('.wa-voice-time');
    var bars = wrap ? wrap.querySelectorAll('.wa-voice-bars span') : [];
    function showDuration() {
      if (!timeEl || !audio.paused) return;
      if (isFinite(audio.duration) && audio.duration > 0) {
        timeEl.textContent = waFmtTime(audio.duration);
      } else if (audio.duration === Infinity && !audio.dataset.durProbe) {
        audio.dataset.durProbe = '1';
        try { audio.currentTime = 1e10; } catch (e) { /* ignore */ }
      }
    }
    audio.addEventListener('loadedmetadata', showDuration);
    audio.addEventListener('durationchange', function () {
      if (audio.dataset.durProbe && isFinite(audio.duration)) {
        delete audio.dataset.durProbe;
        try { audio.currentTime = 0; } catch (e) { /* ignore */ }
      }
      showDuration();
    });
    audio.addEventListener('timeupdate', function () {
      if (audio.dataset.durProbe) return;
      if (timeEl) timeEl.textContent = waFmtTime(audio.currentTime);
      var frac = audio.duration && isFinite(audio.duration)
        ? audio.currentTime / audio.duration : 0;
      bars.forEach(function (b, i) {
        b.classList.toggle('played', i / bars.length <= frac);
      });
    });
    audio.addEventListener('play', function () { if (btn) btn.innerHTML = WA_ICON.pause; });
    audio.addEventListener('pause', function () { if (btn) btn.innerHTML = WA_ICON.play; });
    audio.addEventListener('ended', function () {
      if (btn) btn.innerHTML = WA_ICON.play;
      if (timeEl && isFinite(audio.duration)) timeEl.textContent = waFmtTime(audio.duration);
      bars.forEach(function (b) { b.classList.remove('played'); });
    });
    if (audio.readyState >= 1) showDuration();
  }

  // Sticker save (Ali, 29 Dec 2026): aaya hua sticker khud
  // localStorage mein save ho jaye, baad mein composer ke sticker
  // button se kisi ko bhi bhej sakain. Login/session se koi lena
  // dena nahi — sirf is browser ki apni jagah hai.
  var WA_STICKER_KEY = 'mr_saved_stickers';
  function waSavedStickers() {
    try { return JSON.parse(localStorage.getItem(WA_STICKER_KEY) || '[]'); }
    catch (e) { return []; }
  }
  function waSaveSticker(id, url) {
    try {
      var list = waSavedStickers();
      if (list.some(function (x) { return x.id === id; })) return;
      fetch(url).then(function (r) { return r.blob(); }).then(function (blob) {
        if (!blob || blob.size > 500 * 1024) return;
        var fr = new FileReader();
        fr.onload = function () {
          try {
            var cur = waSavedStickers();
            if (cur.some(function (x) { return x.id === id; })) return;
            cur.unshift({ id: id, data: fr.result });
            localStorage.setItem(WA_STICKER_KEY, JSON.stringify(cur.slice(0, 30)));
          } catch (e) { /* jagah full ho to chup chaap chor dein */ }
        };
        fr.readAsDataURL(blob);
      }).catch(function () {});
    } catch (e) { /* ignore */ }
  }

  function applyWaMedia(id, url) {
    document.querySelectorAll('img.wa-sticker[data-wa-media="' + id + '"]').forEach(function () {
      waSaveSticker(id, url);
    });
    document.querySelectorAll('[data-wa-media="' + id + '"]').forEach(function (el) {
      if (el.classList && el.classList.contains('wa-voice-audio')) wireWaVoice(el);
      if (el.tagName === 'A') el.href = url; else el.src = url;
    });
    document.querySelectorAll('[data-wa-media-link="' + id + '"]').forEach(function (el) {
      el.href = url;
    });
  }

  // Media blob URL laayein (cache ke saath) — hydrate, Open aur Download
  // teeno yehi istemal karte hain.
  var waMediaPromises = {};
  function ensureWaMediaUrl(id) {
    if (waMediaUrls[id]) return Promise.resolve(waMediaUrls[id]);
    if (waMediaPromises[id]) return waMediaPromises[id];
    var headers = {};
    var token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    waMediaPromises[id] = fetchApi('/api/wa-media/' + encodeURIComponent(id), { headers: headers }, 2, true)
      .then(function (res) {
        if (res.status === 401) { showLogin('Session khatam ho gaya — dobara login karein.'); throw new Error('unauthorized'); }
        if (!res.ok) throw new Error('media ' + res.status);
        return res.blob();
      })
      .then(function (blob) {
        waMediaUrls[id] = URL.createObjectURL(blob);
        return waMediaUrls[id];
      })
      .then(function (url) { delete waMediaPromises[id]; return url; },
        function (e) { delete waMediaPromises[id]; throw e; });
    return waMediaPromises[id];
  }

  var waMediaObserver = null;
  var waHydrateActive = 0, waHydrateQueue = [];
  function hydrateOneMediaQueued(id) {
    if (waMediaUrls[id]) { applyWaMedia(id, waMediaUrls[id]); return; }
    waHydrateQueue.push(id);
    pumpHydrateQueue();
  }
  function pumpHydrateQueue() {
    while (waHydrateActive < 3 && waHydrateQueue.length) {
      var id = waHydrateQueue.shift();
      waHydrateActive++;
      hydrateOneMedia(id, function () { waHydrateActive--; pumpHydrateQueue(); });
    }
  }
  function hydrateOneMedia(id, done) {
      ensureWaMediaUrl(id).then(function (url) { applyWaMedia(id, url); })
        .catch(function () {
          document.querySelectorAll('[data-wa-media="' + id + '"]').forEach(function (el) {
            if (el.tagName === 'A') return; // document tap par khud download hoga
            if (el.classList && el.classList.contains('wa-voice-audio')) {
              var vt = el.closest('.wa-voice') && el.closest('.wa-voice').querySelector('.wa-voice-time');
              if (vt) vt.textContent = 'load nahi hua';
              return;
            }
            var note = document.createElement('div');
            note.className = 'wa-media-note';
            note.textContent = 'Media load nahi hua.';
            if (el.parentNode) el.parentNode.replaceChild(note, el);
          });
        })
        .then(function () { if (done) done(); }, function () { if (done) done(); });
  }

  // Media lazy (Ali, 25 Dec 2026): sirf screen ke qareeb wali
  // tasveer/video load ho, poori chat aik saath na khinche.
  function hydrateWaMedia() {
    document.querySelectorAll('.wa-voice-audio').forEach(wireWaVoice);
    // Voice audio display:none hai — IntersectionObserver usay kabhi
    // nahi dekhta, src lagta hi nahi tha, duration 0:00 rehta tha
    // (Ali screenshot 25 Dec 13:18). Voice file chhoti hoti hai,
    // foran load karke asal duration dikhayein.
    var voiceIds = {};
    document.querySelectorAll('.wa-voice-audio').forEach(function (el) {
      var id = el.getAttribute('data-wa-media');
      if (id) voiceIds[id] = true;
    });
    Object.keys(voiceIds).forEach(function (id) {
      if (waMediaUrls[id]) applyWaMedia(id, waMediaUrls[id]);
      else hydrateOneMediaQueued(id);
    });
    var els = document.querySelectorAll('[data-wa-media]:not(.wa-voice-audio)');
    if (!('IntersectionObserver' in window)) {
      var ids = {};
      els.forEach(function (el) { ids[el.getAttribute('data-wa-media')] = true; });
      Object.keys(ids).forEach(hydrateOneMediaQueued);
      return;
    }
    if (!waMediaObserver) {
      waMediaObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          waMediaObserver.unobserve(en.target);
          hydrateOneMediaQueued(en.target.getAttribute('data-wa-media'));
        });
      }, { rootMargin: '500px 0px' });
    }
    els.forEach(function (el) {
      var id = el.getAttribute('data-wa-media');
      if (waMediaUrls[id]) { applyWaMedia(id, waMediaUrls[id]); return; }
      waMediaObserver.observe(el);
    });
  }

  function findThreadMsg(id) {
    var found = null;
    (state.threadMessages || []).forEach(function (m) { if (Number(m.id) === Number(id)) found = m; });
    return found;
  }

  // Jis media ka download webhook par fail ho gaya tha, Meta se ab
  // mangwayein (worker graph_media_id se lata hai). Kamyab ho to message
  // update karke chat dobara render — file phir aam media jaisi khulti hai.
  async function fetchMissingWaMedia(m) {
    var res = await api('/api/wa-media-fetch', { method: 'POST', body: { messageId: m.id } });
    if (!res || !res.mediaId) throw new Error('File nahi mili.');
    m.mediaId = res.mediaId;
    if (res.mediaMime) m.mediaMime = res.mediaMime;
    if (res.mediaName) m.mediaName = res.mediaName;
    renderInbox();
    return res.mediaId;
  }

  function waMediaFilename(m) {
    if (m.mediaName) return m.mediaName;
    var ext = { image: 'jpg', video: 'mp4', audio: 'ogg', sticker: 'webp', document: 'pdf' }[m.type] || 'bin';
    return (m.type || 'media') + '-' + m.id + '.' + ext;
  }

  // Media kholein ya download karein. Save na hua ho to pehle Meta se
  // mangwayein. Popup blocker se bachne ke liye khali window pehle kholte
  // hain, URL milne par usi mein file lagti hai.
  async function openOrDownloadWaMedia(m, download) {
    // App ke andar blob download/open WebView mein nahi chalta tha
    // (v2.0): native bridge file Downloads mein rakhta / kholta hai.
    var bridge = window.MrInsuranceApp;
    var nativeFn = bridge && (download ? bridge.downloadMedia : bridge.openMedia);
    var win = (!nativeFn && !download) ? window.open('', '_blank') : null;
    try {
      var mediaId = m.mediaId || await fetchMissingWaMedia(m);
      if (nativeFn) {
        nativeFn.call(bridge, String(mediaId), waMediaFilename(m), m.mediaMime || '');
        return;
      }
      var url = await ensureWaMediaUrl(mediaId);
      if (download) {
        var a = document.createElement('a');
        a.href = url;
        a.download = waMediaFilename(m);
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast('Download shuru ho gaya.');
      } else if (win) {
        win.location.href = url;
      } else {
        window.open(url, '_blank');
      }
    } catch (e) {
      if (win) win.close();
      if (e.message !== 'unauthorized') toast(e.message || 'File nahi khul saki.');
    }
  }

  async function copyWaText(text, okMsg) {
    // App mein native clipboard pehle (WebView clipboard fail hota
    // tha), phir browser clipboard, phir purana tareeqa — aik fail
    // ho to doosra khud try hota hai.
    try {
      if (window.MrInsuranceApp && window.MrInsuranceApp.copyText &&
          window.MrInsuranceApp.copyText(text)) {
        toast(okMsg || 'Copy ho gaya.');
        return;
      }
    } catch (e) {}
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast(okMsg || 'Copy ho gaya.');
        return;
      }
      throw new Error('no clipboard');
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      toast(ok ? (okMsg || 'Copy ho gaya.') : 'Copy nahi ho saka.');
    } catch (e) {
      toast('Copy nahi ho saka.');
    }
  }


  // Location professional card (Ali, 23 Dec 2026: location par tasveer/
  // map preview bhi aaye, pura WhatsApp jaisa). Upar map jaisi tasveer
  // (sadkon wala design + pin), neeche naam/pata aur "Maps par kholein".
  // Tap karne se Google Maps khulta hai. Asal map tasveer ke liye API
  // key chahiye hoti hai, is liye saaf design wala preview hai — link
  // asal Maps ka hi hai.
  var WA_MAP_SVG = '<svg viewBox="0 0 280 110" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
    '<rect width="280" height="110" fill="#e9f2e4"/>' +
    '<path d="M0 78 C60 70 90 88 150 80 C210 72 240 84 280 76 L280 110 L0 110 Z" fill="#d7ead0"/>' +
    '<path d="M196 0 C206 30 196 58 214 110 L280 110 L280 0 Z" fill="#cfe4f5"/>' +
    '<g stroke="#ffffff" stroke-width="9" fill="none" stroke-linecap="round">' +
    '<path d="M-6 34 C70 26 150 44 286 30"/><path d="M40 -6 C52 34 44 74 62 116"/>' +
    '<path d="M118 -6 C112 36 128 72 118 116"/><path d="M-6 84 C80 76 190 92 286 80"/></g>' +
    '<g stroke="#f6c453" stroke-width="5" fill="none" stroke-linecap="round">' +
    '<path d="M-6 58 C90 50 180 64 286 54"/></g>' +
    '<g stroke="#d5dccf" stroke-width="3" fill="none">' +
    '<path d="M82 -6 C88 40 80 78 92 116"/><path d="M158 -6 C152 34 164 76 156 116"/>' +
    '<path d="M-6 12 C90 6 200 18 286 10"/></g></svg>';

  function waLocationCard(m) {
    var lines = String(m.body || '').split('\n').map(function (s) { return s.trim(); })
      .filter(function (s) { return s; });
    var name = '', addr = [], url = '', coords = null;
    lines.forEach(function (line) {
      var urlMatch = /(https?:\/\/[^\s]+)/.exec(line);
      if (urlMatch) {
        if (!url) url = urlMatch[1];
        line = line.replace(urlMatch[1], '').replace(/[:\-–]\s*$/, '').trim();
        if (!line) return;
      }
      var cm = /\((-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\)/.exec(line);
      if (cm) {
        coords = cm;
        line = line.replace(cm[0], '').trim();
        if (!line) return;
      }
      var nm = /^📍?\s*Location:?\s*(.*)$/i.exec(line);
      if (nm && !name) { name = nm[1].trim(); return; }
      if (/^Assalam-o-Alaikum/i.test(line) || /^Rabta:/i.test(line)) return;
      addr.push(line);
    });
    if (!name && /Saudabad/i.test(url)) name = 'State Life Saudabad Malir Area Office';
    if (!name) name = m.direction === 'out' ? 'Office Location' : 'Location';
    var sub = addr.join(', ');
    if (!sub && /Saudabad/i.test(url)) sub = 'Karachi';
    if (!sub && coords) sub = coords[1] + ', ' + coords[2];
    if (!url) {
      url = coords
        ? 'https://www.google.com/maps?q=' + encodeURIComponent(coords[1] + ',' + coords[2])
        : 'https://www.google.com/maps/search/?api=1&query=' +
          encodeURIComponent([name].concat(addr).join(' '));
    }
    return '<a class="wa-loc-card" target="_blank" rel="noopener" href="' + esc(url) + '">' +
      '<span class="wa-loc-map">' + WA_MAP_SVG +
      '<span class="wa-loc-pin">' + WA_ICON.pin + '</span></span>' +
      '<span class="wa-loc-info"><b>' + esc(name) + '</b>' +
      (sub ? '<span class="wa-loc-addr">' + esc(sub) + '</span>' : '') +
      '<span class="wa-loc-open">Maps par kholein</span></span></a>';
  }

  function waVoiceBars(seed) {
    var out = '';
    var n = Number(seed || 7);
    for (var i = 0; i < 26; i++) {
      n = (n * 9301 + 49297) % 233280;
      var h = 3 + Math.round((n / 233280) * 10);
      out += '<span style="height:' + h + 'px"></span>';
    }
    return out;
  }

  function waBubbleBody(m, sender) {
    var body = String(m.body || '');
    var html = '';
    if (sender) {
      html += '<div class="wa-sender">' + waSenderAvatar(sender, 'wa-sender-avatar') +
        '<span class="wa-sender-name">' + esc(sender.name) + '</span></div>';
    }
    if (m.type === 'auto') html += '<div class="wa-auto-tag">Auto jawab</div>';

    if (m.type === 'reaction') {
      var emoji = body.replace(/^Reaction:\s*/, '');
      html += '<div class="wa-reaction">' + esc(emoji || 'Reaction') + '</div>';
      return html;
    }
    if (m.type === 'location') {
      html += waLocationCard(m);
      return html;
    }
    // Purana haath se bheja gaya sada Maps link bhi card ban jaye —
    // lekin lamba auto-jawab (jis mein link bhi ho) waisa hi rahe.
    if (/google\.com\/maps/.test(body) && body.split('\n').length <= 4 && body.length <= 300) {
      html += waLocationCard(m);
      return html;
    }
    if (m.type === 'contacts') {
      html += '<div class="wa-text">' + waLinkify(body) + '</div>';
      return html;
    }

    var media = waMediaLabel(m);
    if (media) {
      var cached = m.mediaId && waMediaUrls[m.mediaId] ? waMediaUrls[m.mediaId] : '';
      if (m.mediaId && m.type === 'sticker') {
        html += '<img loading="lazy" decoding="async" class="wa-sticker" data-wa-media="' + m.mediaId + '" alt="Sticker"' +
          (cached ? ' src="' + cached + '"' : '') + '>';
      } else if (m.mediaId && m.type === 'image') {
        html += '<a data-wa-media-link="' + m.mediaId + '" target="_blank" rel="noopener"' +
          (cached ? ' href="' + cached + '"' : '') + '>' +
          '<img loading="lazy" decoding="async" class="wa-img" data-wa-media="' + m.mediaId + '" alt="Tasveer"' +
          (cached ? ' src="' + cached + '"' : '') + '></a>';
      } else if (m.mediaId && m.type === 'video') {
        html += '<video class="wa-video" data-wa-media="' + m.mediaId + '" controls playsinline preload="none"' +
          (cached ? ' src="' + cached + '"' : '') + '></video>';
      } else if (m.mediaId && m.type === 'audio') {
        // WhatsApp jaisa chhota voice player (Ali, 25 Dec 2026):
        // tasveer + mic nishan, gol play button, waveform line, waqt.
        // Bara lamba browser wala player nahi.
        html += '<div class="wa-voice" data-wa-voice="' + m.mediaId + '">' +
          '<span class="wa-voice-avatar">' + waSenderAvatar(sender, 'wa-voice-pic') +
          '<span class="wa-voice-mic">' + WA_ICON.mic + '</span></span>' +
          '<button class="wa-voice-play" data-wa-voice-play="' + m.mediaId +
          '" type="button" aria-label="Voice sunain">' + WA_ICON.play + '</button>' +
          '<span class="wa-voice-main"><span class="wa-voice-bars">' + waVoiceBars(m.id) + '</span>' +
          '<span class="wa-voice-time">0:00</span></span>' +
          '<audio class="wa-voice-audio" data-wa-media="' + m.mediaId +
          '" preload="metadata"' + (cached ? ' src="' + cached + '"' : '') + '></audio></div>';
      } else if (m.mediaId && m.type === 'document') {
        // Document par download ka teer (arrow) wazeh nazar aaye aur
        // tap karte hi download shuru ho jaye — professional tareeqa
        // (Ali, 25 Dec 2026). Kholein long-press menu se bhi hai.
        var fname = m.mediaName || body || 'Document';
        html += '<a class="wa-doc" data-wa-media="' + m.mediaId + '" data-wa-doc-download="1"' +
          ' target="_blank" rel="noopener" title="Tap karein — download ho jayega"' +
          (cached ? ' href="' + cached + '"' : '') + '>' +
          '<span class="wa-doc-icon">' + WA_ICON.doc + '</span>' +
          '<span class="wa-doc-main"><b>' + esc(fname) + '</b>' +
          '<small>Tap karein — download ho jayega</small></span>' +
          '<span class="wa-doc-arrow">' + WA_ICON.download + '</span></a>';
      } else if (m.graphMediaId && m.direction === 'in') {
        // File save nahi hui thi magar Meta id maujood hai — tap par
        // worker Meta se la kar khol dega.
        var fname2 = m.mediaName || media;
        html += '<button class="wa-doc wa-doc-btn" data-wa-fetch-msg="' + m.id + '" type="button"' +
          ' title="Tap karein — download ho jayega">' +
          '<span class="wa-doc-icon">' + WA_ICON.doc + '</span>' +
          '<span class="wa-doc-main"><b>' + esc(fname2) + '</b>' +
          '<small>Tap karein — download ho jayega</small></span>' +
          '<span class="wa-doc-arrow">' + WA_ICON.download + '</span></button>';
      } else {
        html += '<div class="wa-media">' + esc(media) + '</div>';
        if (m.direction === 'in') {
          html += '<div class="wa-media-note">Ye file save nahi hui thi — client se dobara mangwa lein.</div>';
        }
      }
      var caption = body.replace(/\[(image|video|audio|document|sticker)\]/g, '').trim();
      if (caption && !(m.type === 'document' && caption === (m.mediaName || ''))) {
        html += '<div class="wa-text">' + waLinkify(caption) + '</div>';
      }
    } else {
      html += '<div class="wa-text">' + waLinkify(body) + '</div>';
    }
    return html;
  }

  // Aik (ya chune hue) message delete karein. Saaf baat: WhatsApp API
  // se bheja gaya message client ke WhatsApp se wapas nahi liya ja
  // sakta — delete sirf dashboard chat se hota hai, client ke paas
  // message reh jata hai. Confirm mein yehi likha aata hai taake
  // ghalat fehmi na ho (Ali, 23 Dec 2026).
  async function deleteWaMessages(ids) {
    if (!ids.length) { toast('Pehle message select karein.'); return false; }
    var sawal = ids.length === 1
      ? 'Ye message delete kar dein?\n\nNote: ye sirf dashboard chat se mitega. Client ke WhatsApp par message reh jayega, wahan se nahi mitega.'
      : ids.length + ' message delete kar dein?\n\nNote: ye sirf dashboard chat se mitenge. Client ke WhatsApp par message reh jayenge, wahan se nahi mitenge.';
    if (!confirm(sawal)) return false;
    var res = await api('/api/wa-messages/delete', { method: 'POST', body: { ids: ids } });
    if (!res || !res.deleted) {
      toast('Ye message delete nahi ho saka.');
      await loadInbox();
      return false;
    }
    var gone = {};
    ids.forEach(function (id) { gone[id] = true; });
    state.threadMessages = state.threadMessages.filter(function (m) { return !gone[m.id]; });
    toast('Dashboard chat se delete ho gaya.');
    renderInbox();
    loadInbox().catch(function () {});
    return true;
  }

  // Bubble ka menu bubble ke paas kholein. Options wohi jo us message
  // ke liye zaroori hon (Ali, 24 Dec 2026): text par Copy, media par
  // Kholein + Download, location par Link copy, Delete hamesha.
  function waMsgMenuItems(m) {
    var items = [];
    var mediaTypes = { image: 1, video: 1, audio: 1, document: 1, sticker: 1 };
    var body = String(m.body || '');
    var caption = body.replace(/\[(image|video|audio|document|sticker)\]/g, '').trim();
    if (mediaTypes[m.type]) {
      if (m.mediaId || m.graphMediaId) {
        items.push({ action: 'open', icon: WA_ICON.open, label: 'Kholein' });
        items.push({ action: 'download', icon: WA_ICON.download, label: 'Download karein' });
      }
      if (caption && caption !== (m.mediaName || '')) {
        items.push({ action: 'copy', icon: WA_ICON.copy, label: 'Copy karein' });
      }
    } else if (m.type === 'location' || /google\.com\/maps/.test(body)) {
      items.push({ action: 'copy-link', icon: WA_ICON.copy, label: 'Link copy karein' });
    } else if (caption) {
      items.push({ action: 'copy', icon: WA_ICON.copy, label: 'Copy karein' });
    }
    items.push({ action: 'forward', icon: WA_ICON.send, label: 'Forward karein' });
    items.push({ action: 'delete', icon: WA_ICON.trash, label: 'Delete', danger: true });
    return items;
  }

  function openWaMsgMenu(id, anchorEl) {
    var menu = $('wa-msg-menu');
    if (!menu) return;
    var m = findThreadMsg(id);
    if (!m || isOptimisticWa(m)) return;
    state.inboxMsgMenuId = id;
    menu.innerHTML = waMsgMenuItems(m).map(function (it) {
      return '<button class="wa-msg-menu-item' + (it.danger ? ' wa-msg-menu-danger' : '') +
        '" data-wa-msg-action="' + it.action + '" type="button">' +
        '<span class="wa-msg-menu-icon">' + it.icon + '</span>' + esc(it.label) + '</button>';
    }).join('');
    menu.hidden = false;
    var r = anchorEl ? anchorEl.getBoundingClientRect() : { right: 16, bottom: 16, left: 16, top: 16 };
    var w = menu.offsetWidth || 190, h = menu.offsetHeight || 52;
    var x = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
    var y = r.bottom + 4;
    if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 4);
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
  }


  function closeWaMsgMenu() {
    var menu = $('wa-msg-menu');
    if (menu) menu.hidden = true;
    state.inboxMsgMenuId = null;
  }

  // Forward (Ali 30 Dec): chat chunein, message wahan chala jaye.
  function openWaForward(m) {
    var old = $('wa-forward-box'); if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'wa-forward-box';
    box.style.cssText = 'position:fixed;inset:0;z-index:80;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center';
    var rows = (state.conversations || []).slice(0, 30).map(function (c) {
      var nm = c.clientName || c.name || c.waId;
      return '<button type="button" data-fwd-to="' + esc(c.waId) + '" style="display:block;width:100%;text-align:left;background:none;border:none;border-bottom:1px solid #eee;padding:13px 16px;font-size:15px;cursor:pointer">' + esc(nm) + '</button>';
    }).join('');
    box.innerHTML = '<div style="background:#fff;border-radius:16px;width:min(92vw,380px);max-height:80vh;overflow:auto">' +
      '<div style="padding:14px 16px;font-weight:700;font-size:16px">Forward karein — chat chunein</div>' + rows +
      '<button type="button" id="wa-fwd-cancel" style="display:block;width:100%;background:none;border:none;padding:13px;font-size:15px;color:#c62828;cursor:pointer">Band karein</button></div>';
    document.body.appendChild(box);
    box.addEventListener('click', async function (ev) {
      if (ev.target === box || ev.target.id === 'wa-fwd-cancel') { box.remove(); return; }
      var b = ev.target.closest('[data-fwd-to]'); if (!b) return;
      box.remove();
      try {
        await api('/api/wa-forward', { method: 'POST', tries: 2, timeoutMs: 20000, body: { messageId: m.id, to: b.dataset.fwdTo } });
        toast('Forward ho gaya.');
        pollInbox();
      } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
    });
  }

  function threadMeta(msgs) {
    // Assignment/client maloomat har message par wohi hoti hai — taaza wala lo.
    return msgs.length ? msgs[msgs.length - 1] : {};
  }

  function copyClientNumber() {
    var numCopy = String(state.openThread || '');
    if (!numCopy) return;
    if (/^92\d{10}$/.test(numCopy)) numCopy = '0' + numCopy.slice(2);
    copyWaText(numCopy, 'Number copy ho gaya — paste karke call kar lein.');
  }

  // 24 ghante window (Ali, 26 Dec 2026): client ke aakhri message
  // se 24h ke andar aam message ja sakta hai, us ke baad sirf
  // approved template. lastIncomingAt worker deta hai; na ho to
  // purani maloomat se andaza (aakhri message client ka ho to wohi).
  // Waqt hamesha customer ke aakhri AAYE hue (incoming) message ka
  // hai, hamare bheje hue ka nahi (Ali, 26 Dec 2026). Worker ISO
  // UTC bhejta hai; purani rows mein baghair Z wala waqt bhi UTC hi
  // hai, use Pakistan waqt samajh kar 5 ghante peeche na karein.
  function waParseTime(v) {
    if (v === null || v === undefined || v === '') return NaN;
    if (typeof v === 'number' || /^\d+$/.test(String(v))) {
      var n = Number(v);
      return n > 1e12 ? n : n * 1000;
    }
    var str = String(v).trim();
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(str)) {
      str = str.replace(' ', 'T') + 'Z';
    }
    return Date.parse(str);
  }
  function waPktClock(t) {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Karachi', hour: 'numeric', minute: '2-digit', hour12: true
      }).format(new Date(t));
    } catch (e) { return ''; }
  }
  function waWindowInfo(lastIncomingAt, fallback) {
    var t = waParseTime(lastIncomingAt);
    if (isNaN(t)) t = waParseTime(fallback);
    if (isNaN(t)) return { open: false, ago: 'koi message nahi aaya' };
    var diff = Date.now() - t;
    var mins = Math.max(0, Math.floor(diff / 60000));
    var ago = mins < 1 ? 'abhi'
      : mins < 60 ? mins + ' minute pehle'
      : mins < 1440 ? Math.floor(mins / 60) + ' ghante pehle'
      : Math.floor(mins / 1440) + ' din pehle';
    var clock = waPktClock(t);
    if (clock) ago += ' (' + clock + ' Pakistan time)';
    return { open: diff < 24 * 3600 * 1000, ago: ago };
  }
  function waWindowLine(info) {
    return info.open
      ? '<div class="wa-window wa-window-open">Aakhri Message: ' + esc(info.ago) +
        ' \u2022 Window Khuli Hai</div>'
      : '<div class="wa-window wa-window-closed">Aakhri Message: ' + esc(info.ago) +
        ' \u2022 24h Window Band Hai - Client khud message kare to window khulegi</div>';
  }


  // SR Assigned (Ali, 31 Dec 2026): 24h Se Zyada Wale filter ki jagah.
  // Sirf yehi izafa hai — maujooda /api/lead-assignments aur assign/
  // release wale purane button hi istemal hotay hain, worker nahi badla.
  var srAssignmentsLoading = false;
  async function loadSrAssignments() {
    if (srAssignmentsLoading || isSr()) return;
    srAssignmentsLoading = true;
    try {
      var d = await api('/api/lead-assignments');
      state.srAssignments = (d.assignments || []).filter(function (a) {
        return a.status === 'active';
      });
    } catch (e) {
      if (e.message !== 'unauthorized') toast(e.message);
      if (!state.srAssignments) state.srAssignments = [];
    } finally {
      srAssignmentsLoading = false;
      if (state.inboxFilter === 'srassigned' && !state.openThread) renderInbox();
    }
  }
  // Bande teeno jagah se milte hain (Ali, 31 Dec 2026 zero wala masla):
  // pehle sirf lead_assignments ginay ja rahe thay, is liye jo bande
  // pehle se SR ke paas thay (sheet clients + inbox chats) zero aa
  // rahe thay. Ab sheet client, inbox chat aur lead assign — teeno
  // mila kar, aik banda aik hi dafa (number se pehchan). Lead assign
  // ho to banda usi SR ke paas ginay ga, warna sheet wale SR ke paas.
  function srBande() {
    var byKey = {}, order = [];
    var put = function (key, entry) {
      if (!byKey[key]) { byKey[key] = entry; order.push(key); }
      return byKey[key];
    };
    (state.clients || []).forEach(function (cl) {
      if (!cl.srId || Number(cl.srId) === 1) return;
      var wa = normalizeWaNumber(cl.phone || '');
      var e = put(wa || ('client:' + cl.id), {
        waId: wa, name: cl.name || '', phone: cl.phone || wa,
        ownerSrId: Number(cl.srId), leadAssigned: false,
        policyNo: cl.policyNo || '', hasConv: false
      });
      if (!e.policyNo && cl.policyNo) e.policyNo = cl.policyNo;
    });
    (state.conversations || []).forEach(function (c) {
      var owner = c.assignedSrId || c.srId;
      if (!owner || Number(owner) === 1) return;
      var wa = normalizeWaNumber(c.waId || '');
      var e = put(wa || ('wa:' + c.waId), {
        waId: c.waId, name: c.clientName || c.name || '', phone: c.waId,
        ownerSrId: Number(owner), leadAssigned: !!c.assignedSrId,
        policyNo: '', hasConv: true
      });
      e.hasConv = true;
      if (!e.waId) e.waId = c.waId;
      if (c.clientName) e.name = c.clientName;
      else if (!e.name && c.name) e.name = c.name;
      if (c.assignedSrId) {
        e.ownerSrId = Number(c.assignedSrId);
        e.leadAssigned = true;
      }
    });
    (state.srAssignments || []).forEach(function (a) {
      if (!a.assignedSrId || Number(a.assignedSrId) === 1) return;
      var wa = normalizeWaNumber(a.waId || '');
      var e = put(wa || ('wa:' + a.waId), {
        waId: a.waId, name: a.lastName || '', phone: a.waId,
        ownerSrId: Number(a.assignedSrId), leadAssigned: true,
        policyNo: '', hasConv: false
      });
      e.ownerSrId = Number(a.assignedSrId);
      e.leadAssigned = true;
      if (!e.waId) e.waId = a.waId;
      if (!e.name && a.lastName) e.name = a.lastName;
    });
    return order.map(function (k) { return byKey[k]; });
  }
  function srAssignedHtml() {
    if (!state.srAssignments && !(state.clients || []).length &&
        !(state.conversations || []).length) {
      return '<p class="empty">Assign bande load ho rahe hain…</p>';
    }
    var bandeAll = srBande();
    var srs = state.srs.filter(function (x) { return x.id !== 1; });
    var selId = state.srAssignedSrId;
    if (!selId) {
      if (!srs.length) return '<p class="empty">SR list load ho rahi hai…</p>';
      return '<div class="wa-list">' + srs.map(function (sr) {
        var count = bandeAll.filter(function (a) {
          return Number(a.ownerSrId) === Number(sr.id);
        }).length;
        return '<div class="wa-contact" data-sr-assigned-sr="' + sr.id + '">' +
          waAvatar(sr.name, sr.id) +
          '<div class="wa-contact-main"><div class="wa-contact-top"><b>' +
          esc(sr.name) + '</b></div>' +
          '<div class="wa-contact-sub">' + count + ' bande assign</div>' +
          '</div>' +
          (count ? '<span class="wa-unread-badge">' + count + '</span>' : '') +
          '</div>';
      }).join('') + '</div>';
    }
    var srSel = null;
    srs.forEach(function (x) { if (Number(x.id) === Number(selId)) srSel = x; });
    var bande = bandeAll.filter(function (a) {
      return Number(a.ownerSrId) === Number(selId);
    });
    var canChange = !!(state.me && state.me.role === 'admin');
    var optsFor = function (cur) {
      return srs.map(function (x) {
        return '<option value="' + x.id + '"' +
          (Number(cur) === Number(x.id) ? ' selected' : '') + '>' +
          esc(x.name) + '</option>';
      }).join('');
    };
    return '<div style="margin-bottom:10px"><button type="button" class="btn btn-small" ' +
      'data-sr-assigned-back="1">← Sab SR</button> <b>' +
      esc(srSel ? srSel.name : '') + '</b> — ' + bande.length + ' bande assign</div>' +
      (bande.length ? '<div class="wa-list">' + bande.map(function (a) {
        var name = a.name || a.phone || a.waId;
        var sub = (a.phone || a.waId || '') +
          (a.leadAssigned ? ' • Lead assign' : ' • Sheet client') +
          (a.policyNo ? ' • Policy ' + a.policyNo : '');
        return '<div class="wa-contact">' + waAvatar(name, a.waId || a.phone) +
          '<div class="wa-contact-main"><div class="wa-contact-top">' +
          (a.hasConv && a.waId
            ? '<b data-thread="' + esc(a.waId) + '" style="cursor:pointer">' + esc(name) + '</b>'
            : '<b>' + esc(name) + '</b>') + '</div>' +
          '<div class="wa-contact-sub">' + esc(sub) + '</div>' +
          (canChange && a.leadAssigned && a.waId
            ? '<span class="sr-phone-row wa-assign-row"><select data-lead-assign-sr="' +
              esc(a.waId) + '">' + optsFor(a.ownerSrId) + '</select>' +
              '<button class="btn btn-small" data-lead-assign="' + esc(a.waId) +
              '">SR badlein</button>' +
              '<button class="btn btn-small" data-lead-release="' + esc(a.waId) +
              '">Assign hata dein</button></span>'
            : '') +
          '</div></div>';
      }).join('') + '</div>'
      : '<p class="empty">Is SR ko koi banda assign nahi hai.</p>');
  }

  function inboxListHtml() {
      // Tamam chats, koi limit nahi — purani chat bhi list mein rehti
      // hai. Oopar search hai taake purani chat foran mil jaye.
      var q = String(state.inboxSearch || '').trim().toLowerCase();
      var filter = state.inboxFilter || 'all';
      var totalUnread = 0;
      state.conversations.forEach(function (c) { totalUnread += Number(c.unreadCount || 0); });
      // Naya message wali chat sab se oopar (aakhri message id desc).
      var order = state.conversations.slice()
        .sort(function (a, b) { return Number(b.id || 0) - Number(a.id || 0); })
        .filter(function (last) {
          if (filter === 'unread' && !Number(last.unreadCount || 0)) return false;
          if (filter === 'read' && Number(last.unreadCount || 0)) return false;
          if (!q) return true;
          var hay = ((last.clientName || '') + ' ' + (last.name || '') + ' ' + last.waId +
            ' ' + waPreview(last)).toLowerCase();
          return hay.indexOf(q) !== -1;
        })
        .map(function (last) { return { waId: last.waId, last: last }; });
      var tabBtn = function (key, label) {
        return '<button type="button" class="wa-filter-tab' + (filter === key ? ' active' : '') +
          '" data-inbox-filter="' + key + '">' + label + '</button>';
      };
      var searchOpen = !!state.inboxSearchOpen || !!q;
      return '<div class="wa-list-top"><div class="wa-filter-tabs">' +
        tabBtn('all', 'Sab') +
        tabBtn('unread', 'Unread' + (totalUnread ? ' <span class="wa-unread-badge">' +
          (totalUnread > 99 ? '99+' : totalUnread) + '</span>' : '')) +
        tabBtn('read', 'Read') +
        (isSr() ? '' : tabBtn('srassigned', 'SR Assigned')) + '</div>' +
        '<button type="button" class="wa-search-btn' + (searchOpen ? ' active' : '') +
        '" id="inbox-search-toggle" aria-label="Chat dhoondein" title="Chat dhoondein">' +
        WA_ICON.search + '</button></div>' +
        (searchOpen
          ? '<div class="wa-search"><input id="inbox-search" type="search" ' +
            'placeholder="Naam ya number likhein" value="' + esc(state.inboxSearch || '') + '">' +
            '<button type="button" class="wa-search-close" id="inbox-search-close" ' +
            'aria-label="Search band karein">' + WA_ICON.x + '</button></div>'
          : '') +
        (filter === 'srassigned' ? srAssignedHtml() :
        (order.length ? '' : '<p class="empty">' +
          (filter === 'unread' ? 'Koi unread chat nahi hai — sab parha hua hai.' :
           filter === 'read' ? 'Koi read chat nahi mili.' :
           'Is naam/number ki koi chat nahi mili.') + '</p>') +
        '<div class="wa-list">' + order.map(function (t) {
        var waId = t.waId, last = t.last;
        var name = last.clientName || last.name || waId;
        var sub = '';
        if (!isSr()) {
          if (last.assignedSrName) sub = 'Lead → ' + last.assignedSrName;
          else if (last.srName) sub = 'SR: ' + last.srName;
          else sub = 'Naya number';
          if (last.interested) sub += ' • Interested';
        }
        var unread = Number(last.unreadCount || 0);
        var win = waWindowInfo(last.lastIncomingAt,
          last.direction === 'in' ? last.createdAt : '');
        return '<div class="wa-contact' + (unread ? ' wa-contact-unread' : '') + (waId === state.openThread ? ' wa-contact-active' : '') +
          '" data-thread="' + esc(waId) + '">' + waAvatar(name, waId) +
          '<div class="wa-contact-main"><div class="wa-contact-top"><b class="' +
          (win.open ? 'wa-name-open' : 'wa-name-closed') + '">' + esc(name) + '</b>' +
          (last.blocked ? '<span class="wa-blocked-tag">Blocked</span>' : '') +
          '<time>' + esc(waListTime(last.createdAt)) + '</time></div>' +
          '<div class="wa-contact-row"><div class="wa-contact-preview">' + esc(waPreview(last)) + '</div>' +
          (unread ? '<span class="wa-unread-badge">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
          '</div>' +
          (sub ? '<div class="wa-contact-sub">' + esc(sub) + '</div>' : '') +
          waWindowLine(win) +
          '</div></div>';
      }).join('') + '</div>');

  }

  function inboxThreadHtml() {
    var msgs = waSortAsc(state.threadMessages);
    var meta = state.threadMeta || threadMeta(msgs);
    // Naam header mein barqarar (Ali, 26 Dec 2026): aakhri message
    // hamari taraf se gaya ho to us par client ka naam nahi hota,
    // is liye naam list wali chat se, warna client ke apne kisi
    // message se lein — sirf number kabhi na reh jaye.
    var convName = '';
    state.conversations.forEach(function (c) {
      if (c.waId === state.openThread && (c.clientName || c.name)) {
        convName = c.clientName || c.name;
      }
    });
    var msgName = '';
    msgs.forEach(function (m) {
      if (m.direction === 'in' && (m.clientName || m.name)) {
        msgName = m.clientName || m.name;
      }
    });
    var name = meta.clientName || meta.name || convName || msgName || state.openThread;
    var convLastIn = '';
    state.conversations.forEach(function (c) {
      if (c.waId === state.openThread && c.lastIncomingAt) convLastIn = c.lastIncomingAt;
    });
    var lastInAt = meta.lastIncomingAt || convLastIn || '';
    msgs.forEach(function (m) {
      if (m.direction === 'in' && m.createdAt &&
          waParseTime(m.createdAt) > (waParseTime(lastInAt) || 0)) lastInAt = m.createdAt;
    });
    var winInfo = waWindowInfo(lastInAt, '');
    state.threadWindowOpen = winInfo.open;
    var selectMode = !!state.inboxSelectMode;

    var html = '<div class="wa-chat">';
    // Header: wapas, naam/number, select toggle
    html += '<div class="wa-chat-head">' +
      '<div class="wa-chat-head-main">' +
      '<button class="wa-back" id="inbox-back" type="button" aria-label="Wapas">' + WA_ICON.back + '</button>' +
      waAvatar(name, state.openThread) +
      '<div class="wa-chat-title"><b class="' +
      (winInfo.open ? 'wa-name-open' : 'wa-name-closed') + '">' + esc(name) + '</b>' +
      '<span class="wa-client-number" id="inbox-client-number" ' +
      'role="button" tabindex="0" title="Number dabayein to copy ho jayega">' + esc(state.openThread) + '</span></div>' +
      (meta.blocked ? '<span class="wa-blocked-tag">Blocked</span>' : '') +
      '</div>' +
      '<div class="wa-chat-head-actions">' +
      '<button class="wa-copy-number" id="inbox-copy-number" type="button">Number copy</button>' +
      '<button class="btn btn-small wa-head-btn" id="inbox-block-toggle" type="button">' +
      (meta.blocked ? 'Unblock' : 'Block') + '</button>' +
      '<button class="btn btn-small wa-head-btn wa-head-danger" id="inbox-chat-delete" type="button">Chat delete</button>' +
      '<button class="btn btn-small wa-head-btn" id="inbox-select-toggle" type="button">' +
      (selectMode ? 'Cancel' : 'Select') + '</button></div></div>' +
      '<div class="wa-window-banner ' +
      (winInfo.open ? 'wa-window-open' : 'wa-window-closed') + '">Aakhri Message: ' +
      esc(winInfo.ago) + (winInfo.open
        ? ' \u2022 Window Khuli Hai'
        : ' \u2022 24h Window Band Hai - Client khud message kare to window khulegi') + '</div>' +
      (meta.blocked
        ? '<div class="wa-blocked-banner">Ye client blocked hai — is ke message par auto-reply nahi jayega, ' +
          'aur aap bhi message nahi bhej sakte. Bhejna ho to pehle Unblock karein.</div>'
        : '');

    // Admin-only assign controls (SR ko kabhi nahi dikhte)
    if (!isSr()) {
      var tag = '';
      if (meta.assignedSrName) {
        tag = 'Lead → ' + meta.assignedSrName;
        if (meta.srName && meta.srName !== meta.assignedSrName) tag += ' • SR: ' + meta.srName;
      } else if (meta.srName) tag = 'SR: ' + meta.srName;
      else tag = 'Naya number';
      if (meta.interested) tag += ' • Interested';
      var opts = state.srs.filter(function (s) { return s.id !== 1; }).map(function (s) {
        return '<option value="' + s.id + '"' + (meta.assignedSrId === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>';
      }).join('');
      html += '<div class="wa-admin-row"><span class="tag">' + esc(tag) + '</span>' +
        '<span class="sr-phone-row wa-assign-row"><select data-lead-assign-sr="' + esc(state.openThread) + '">' + opts + '</select>' +
        '<button class="btn btn-small" data-lead-assign="' + esc(state.openThread) + '">' +
        (meta.assignedSrId ? 'SR badlein' : 'SR ko assign karein') + '</button>' +
        (meta.assignedSrName
          ? '<button class="btn btn-small" data-lead-release="' + esc(state.openThread) + '">Assign hata dein</button>' : '') +
        '</span></div>';
    }

    if (selectMode) {
      html += '<div class="wa-select-bar"><label><input type="checkbox" id="inbox-select-all"> Select All</label>' +
        '<button class="btn btn-small btn-danger" id="inbox-delete-selected" type="button">Delete Selected</button></div>';
    }

    // Bubbles
    html += '<div class="wa-messages" id="wa-messages">';
    if (state.threadHasMore) {
      html += '<div class="wa-load-older"><button class="btn btn-small" id="inbox-load-older" type="button">' +
        'Purane message dekhein</button></div>';
    }
    if (!msgs.length) html += '<p class="empty">' +
      (threadLoadFailedWaId === state.openThread
        ? 'Chat load nahi hui — peeche dobara koshish ho rahi hai…'
        : 'Chat load ho rahi hai…') + '</p>';
    var lastDay = '';
    msgs.forEach(function (m) {
      var day = waDayKey(m.createdAt);
      if (day !== lastDay) {
        lastDay = day;
        html += '<div class="wa-day"><span>' + esc(waDayLabel(m.createdAt)) + '</span></div>';
      }
      var out = m.direction === 'out';
      html += '<div class="wa-row ' + (out ? 'out' : 'in') + '">' +
        (selectMode && !isOptimisticWa(m) ? '<input type="checkbox" class="inbox-check wa-check" value="' + m.id + '">' : '') +
        '<div class="wa-bubble ' + (out ? 'out' : 'in') + (m.type === 'audio' ? ' wa-bubble-voice' : '') + '" data-wa-bubble="' + m.id + '">' +
        // WhatsApp jaisa chota teer (chevron): dabane se Delete ka menu
        // khulta hai. Mobile par bubble ko dair tak dabane (long-press)
        // se bhi wohi menu khulta hai. Select mode mein ye nahi dikhta,
        // wahan checkbox + Delete pehle se hai.
        (selectMode || isOptimisticWa(m) ? '' : '<button class="wa-msg-menu-btn" data-wa-msg-menu="' + m.id +
          '" type="button" aria-label="Message options" title="Message options">' + WA_ICON.chevron + '</button>') +
        waBubbleBody(m, out
          ? { name: 'Mr Insurance', logo: true }
          : { name: name, waId: state.openThread }) +
        '<span class="wa-time">' + esc(waStamp(m.createdAt)) +
        (out ? ' ' + waTicks(m) : '') + '</span>' +
        (out && m.status === 'failed'
          ? '<span class="wa-failed-note">Nahi gaya' +
            (m.statusError ? ' — ' + esc(m.statusError) : '') + '</span>'
          : '') +
        '</div>' +
        (selectMode && !isOptimisticWa(m) ? '<button class="btn btn-small wa-del-one" data-inbox-delete="' + m.id + '" type="button">Delete</button>' : '') +
        '</div>';
    });
    html += '</div>';
    // Aik message ka menu — options message ke hisaab se bante hain
    // (Copy / Kholein / Download / Delete), openWaMsgMenu bharta hai.
    html += '<div id="wa-msg-menu" class="wa-msg-menu" hidden></div>';

    // Composer: attach + likhein + mic/send (WhatsApp jaisa). Khali box
    // par mic dikhta hai (voice message), likhte hi send button aa jata hai.
    var file = state.inboxFile;
    var hasText = !!(state.inboxDraft || '').trim();
    html += '<div class="wa-composer">' +
      '<div id="wa-file-chip" class="wa-file-chip"' + (file ? '' : ' hidden') + '>' +
      (file ? '<span class="wa-chip-icon">' + WA_ICON.doc + '</span><span class="wa-chip-name">' +
        esc(file.name) + ' (' + Math.max(1, Math.round(file.size / 1024)) + ' KB)</span>' +
        ' <button id="wa-file-remove" type="button" aria-label="File hatayein">' + WA_ICON.x + '</button>' : '') + '</div>' +
      '<div class="wa-composer-row" id="wa-composer-row">' +
      '<div class="wa-attach-wrap"' + (winInfo.open ? '' : ' hidden') + '>' +
      '<div id="wa-attach-menu" class="wa-attach-menu" hidden>' +
      '<button id="wa-menu-file" class="wa-menu-item" type="button">' +
      '<span class="wa-menu-icon wa-menu-file">' + WA_ICON.image + '</span>Tasveer / PDF</button>' +
      '<button id="wa-menu-location" class="wa-menu-item" type="button">' +
      '<span class="wa-menu-icon wa-menu-loc">' + WA_ICON.pin + '</span>Office location bhejein</button>' +
      '</div>' +
      '<button id="wa-attach-btn" class="wa-attach" type="button" aria-label="Attach karein" title="Tasveer, PDF ya office location">' + WA_ICON.clip + '</button>' +
      '</div>' +
      '<input type="file" id="wa-file-input" accept="image/jpeg,image/png,application/pdf" hidden>' +
      (winInfo.open ? '<button id="wa-sticker-btn" class="wa-sticker-btn" type="button" aria-label="Saved sticker bhejein" title="Saved sticker">☺</button>' : '') +
      (winInfo.open
        ? '<textarea id="wa-composer-text" rows="1" placeholder="Message likhein…">' + esc(state.inboxDraft || '') + '</textarea>'
        : '<textarea id="wa-composer-text" rows="1" disabled placeholder="24h Window Band Hai - Client khud message kare to window khulegi"></textarea>') +
      '<button id="wa-mic-btn" class="wa-send wa-mic" type="button" aria-label="Voice message record karein" title="Voice message"' +
      (!winInfo.open || hasText || file ? ' hidden' : '') + '>' + WA_ICON.mic + '</button>' +
      '<button id="wa-send-btn" class="wa-send" type="button" aria-label="Bhejein" title="Bhejein"' +
      (winInfo.open && (hasText || file) ? '' : ' hidden') + '>' + WA_ICON.send + '</button>' +
      '</div>' +
      '<div class="wa-composer-row wa-record-row" id="wa-record-row" hidden>' +
      '<button id="wa-record-cancel" class="wa-record-cancel" type="button" aria-label="Recording cancel karein" title="Cancel">' + WA_ICON.trash + '</button>' +
      '<span class="wa-record-dot" aria-hidden="true"></span>' +
      '<span class="wa-record-time" id="wa-record-time">0:00</span>' +
      '<canvas id="wa-record-wave" class="wa-record-wave" width="240" height="36" aria-hidden="true"></canvas>' +
      '<span class="wa-record-label" id="wa-record-label">Recording… bolain</span>' +
      '<button id="wa-record-pause" class="wa-record-pause" type="button" aria-label="Recording rokain / dobara shuru karein" title="Rokain">' + WA_ICON.pause + '</button>' +
      '<button id="wa-record-send" class="wa-send" type="button" aria-label="Voice message bhejein" title="Bhejein">' + WA_ICON.send + '</button>' +
      '</div>' +
      '<div id="wa-sticker-panel" class="wa-sticker-panel" hidden></div>' +
      '<div class="wa-composer-hint">Jawab API number se jayega — aap ka apna number client ko nahi milega. Pin wale button se tasveer/PDF ya office location, mic se voice message bhej sakte hain.</div>' +
      '</div></div>';

    return html;
  }


  // Chat ko pakka neeche rakhein (Ali, 25 Dec 2026 — v30z).
  // Asal kharabi: CSS scroll-behavior:smooth ki wajah se scrollTop
  // set karne par lambi animation chalti thi; darmiyan mein onscroll
  // ne stick-bottom band kar diya, phir baad wale goBottom ruk gaye
  // aur chat oopar hi reh gayi. Ab: programmatic scroll hamesha
  // instant, aur stick halat sirf user ke apne scroll se badalti hai.
  function waGoBottom() {
    var box = $('wa-messages');
    if (!box || !state.waStickBottom) return;
    box.style.scrollBehavior = 'auto';
    box.scrollTop = box.scrollHeight;
  }
  function waStickSoon() {
    waGoBottom();
    if (window.requestAnimationFrame) {
      requestAnimationFrame(function () {
        waGoBottom();
        requestAnimationFrame(waGoBottom);
      });
    }
    setTimeout(waGoBottom, 120);
    setTimeout(waGoBottom, 450);
    setTimeout(waGoBottom, 900);
  }
  // Keyboard khule/band ho ya screen ghume to neeche hi rahein.
  if (window.visualViewport && !window.__miWaViewportHook) {
    window.__miWaViewportHook = true;
    window.visualViewport.addEventListener('resize', function () {
      if (state.openThread && state.waStickBottom) waStickSoon();
    });
  }
  window.addEventListener('resize', function () {
    if (state.openThread && state.waStickBottom) waStickSoon();
  });

  function waFmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return '0:00';
    var m = Math.floor(sec / 60), s2 = Math.floor(sec % 60);
    return m + ':' + (s2 < 10 ? '0' : '') + s2;
  }
  async function toggleWaVoice(btn) {
    var wrap = btn.closest('.wa-voice');
    var audio = wrap && wrap.querySelector('.wa-voice-audio');
    if (!audio) return;
    if (!audio.paused) { audio.pause(); return; }
    document.querySelectorAll('.wa-voice-audio').forEach(function (a) {
      if (a !== audio && !a.paused) a.pause();
    });
    if (!audio.src) {
      try { audio.src = await ensureWaMediaUrl(btn.dataset.waVoicePlay); }
      catch (e) { toast('Voice load nahi hua.'); return; }
    }
    wireWaVoice(audio);
    audio.play().catch(function () { toast('Voice nahi chala.'); });
  }


  function renderInbox() {
    var desktop = window.matchMedia && window.matchMedia('(min-width: 900px)').matches;
    // Chat khuli ho to mobile par poori screen (WhatsApp jaisa):
    // oopar wala dashboard header/tabs chhup jate hain. Desktop par
    // WhatsApp Web jaisa: chat list left, chat right.
    document.body.classList.toggle('wa-chat-open', !!state.openThread && !desktop);
    var el = $('list-inbox');
    if (!state.conversations.length && !state.openThread) {
      el.innerHTML = '<p class="empty">Abhi koi message nahi aya.</p>';
      return;
    }
    var ta = $('wa-composer-text');
    if (ta) state.inboxDraft = ta.value;
    var box = $('wa-messages');
    // Scroll position yaad rakhein (Ali, 25 Dec 2026): innerHTML badalne
    // se box oopar reset ho jata tha, voice bhejne ke baad chat oopar
    // chali jati thi. Neeche hon to neeche hi rahein (naya message khud
    // nazar aaye), purane parhne oopar gaye hon to wahin rahein,
    // zabardasti neeche na kheenchein.
    var prevTop = box ? box.scrollTop : 0;
    var nearBottom = !box || (box.scrollHeight - box.scrollTop - box.clientHeight < 160);
    if (state.inboxScrollBottom) nearBottom = true;
    state.waStickBottom = nearBottom;
    if (desktop) {
      el.innerHTML = '<div class="wa-desktop"><div class="wa-pane-list">' + inboxListHtml() +
        '</div><div class="wa-pane-chat">' +
        (state.openThread ? inboxThreadHtml()
          : '<div class="wa-pane-empty">Left se koi chat chunein — message yahan khulega.</div>') +
        '</div></div>';
    } else if (!state.openThread) {
      el.innerHTML = inboxListHtml();
      return;
    } else {
      el.innerHTML = inboxThreadHtml();
    }
    var newBox = $('wa-messages');
    if (newBox) {
      // Stick halat SIRF user ke apne scroll se badle (touch, wheel,
      // scrollbar pakarna). Programmatic scroll ke onscroll se nahi —
      // wohi purani kharabi thi.
      var userScroll = false, userScrollTimer = null;
      var markUser = function () {
        userScroll = true;
        clearTimeout(userScrollTimer);
        userScrollTimer = setTimeout(function () { userScroll = false; }, 250);
      };
      newBox.addEventListener('touchmove', markUser, { passive: true });
      newBox.addEventListener('wheel', markUser, { passive: true });
      newBox.addEventListener('pointerdown', markUser);
      newBox.onscroll = function () {
        if (!userScroll) return;
        state.waStickBottom =
          (newBox.scrollHeight - newBox.scrollTop - newBox.clientHeight < 160);
      };
      // Tasveer/voice load ho to unchai barhti hai — neeche hi rahein.
      newBox.addEventListener('load', function () {
        if (state.waStickBottom) waStickSoon();
      }, true);
      newBox.addEventListener('loadedmetadata', function () {
        if (state.waStickBottom) waStickSoon();
      }, true);
      // Box ki unchai badle (keyboard, composer bara) to neeche rahein.
      if (window.ResizeObserver) {
        if (state.waBoxObserver) state.waBoxObserver.disconnect();
        state.waBoxObserver = new ResizeObserver(function () {
          if (state.waStickBottom) waGoBottom();
        });
        state.waBoxObserver.observe(newBox);
      }
      if (nearBottom) {
        state.waStickBottom = true;
        waStickSoon();
      } else {
        // Purane message parh rahe hain: wohi jagah wapas rakhein.
        newBox.style.scrollBehavior = 'auto';
        newBox.scrollTop = prevTop;
      }
    }
    state.inboxScrollBottom = false;
    autoGrowComposer();
    hydrateWaMedia();
    // Recording chal rahi ho to screen dobara banne par recording
    // bar wapas dikhayein — pehle bar gayab ho jati thi aur voice
    // ruk jata tha (Ali, 28 Dec 2026).
    if ((typeof waRecorder !== 'undefined' && waRecorder) ||
        (typeof waNativeRecording !== 'undefined' && waNativeRecording)) {
      setRecordUi(true);
      var recTime = $('wa-record-time');
      if (recTime && waRecordStart) recTime.textContent = fmtRecordTime(recordElapsedMs());
    }
  }

  function autoGrowComposer() {
    var ta = $('wa-composer-text');
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
  }

  function validateAttach(file) {
    if (!file) return '';
    var isImg = file.type === 'image/jpeg' || file.type === 'image/png';
    var isPdf = file.type === 'application/pdf';
    if (!isImg && !isPdf) return 'Sirf JPG/PNG tasveer ya PDF bhej sakte hain.';
    if (isImg && file.size > 5 * 1024 * 1024) return 'Tasveer 5 MB se bari hai. Choti tasveer bhejein.';
    if (isPdf && file.size > 10 * 1024 * 1024) return 'PDF 10 MB se bari hai. Choti file bhejein.';
    return '';
  }

  async function apiForm(path, formData) {
    var headers = {};
    var token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    // Voice/file send dono route par (26 Dec 2026): pehla route
    // 405 de to doosra lazmi try ho, warna voice ruk jata hai.
    var res = await fetchApi(path, { method: 'POST', headers: headers, body: formData }, 3, true, 30000); // voice/file upload ko 30 second (28 Dec 2026: 8 second par voice ruk jata tha)
    if (res.status === 401) { showLogin('Session khatam ho gaya — dobara login karein.'); throw new Error('unauthorized'); }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
    return data;
  }

  // Khali box = mic, likha/file laga = send (WhatsApp jaisa).
  function syncComposerButtons() {
    var ta = $('wa-composer-text');
    var mic = $('wa-mic-btn'), send = $('wa-send-btn');
    if (!mic || !send) return;
    var has = !!((ta && ta.value.trim()) || state.inboxFile);
    mic.hidden = has;
    send.hidden = !has;
  }

  // Paste button (Ali, 28 Dec 2026): Ctrl+V na chale to button se
  // clipboard ka text message box mein aa jaye.
  async function pasteIntoComposer() {
    var ta = $('wa-composer-text');
    if (!ta || ta.disabled) return;
    try {
      if (navigator.clipboard.read) {
        var items = await navigator.clipboard.read();
        for (var ii = 0; ii < items.length; ii++) {
          var types = items[ii].types || [];
          for (var tt = 0; tt < types.length; tt++) {
            if (types[tt] === 'image/png' || types[tt] === 'image/jpeg') {
              var blob = await items[ii].getType(types[tt]);
              var ext = types[tt] === 'image/png' ? 'png' : 'jpg';
              var imgFile = new File([blob], 'paste-tasveer.' + ext, { type: types[tt] });
              var imgErr = validateAttach(imgFile);
              if (imgErr) { toast(imgErr); return; }
              state.inboxFile = imgFile;
              renderInbox();
              var ct2 = $('wa-composer-text');
              if (ct2) ct2.focus();
              toast('Tasveer lag gayi — bhejne ke liye send dabayein.');
              return;
            }
          }
        }
      }
      var text = await navigator.clipboard.readText();
      if (!text) { toast('Clipboard khali hai — pehle kuch copy karein.'); ta.focus(); return; }
      var start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
      var end = ta.selectionEnd == null ? ta.value.length : ta.selectionEnd;
      ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
      state.inboxDraft = ta.value;
      ta.focus();
      ta.setSelectionRange(start + text.length, start + text.length);
      autoGrowComposer(); syncComposerButtons();
    } catch (e) {
      ta.focus();
      toast('Paste ki ijazat nahi mili — box mein click karke Ctrl+V dabayein.');
    }
  }

  async function sendWaComposer() {
    var to = state.openThread;
    if (!to) return;
    var ta = $('wa-composer-text');
    var text = ta ? ta.value.trim() : '';
    var file = state.inboxFile || null;
    if (!text && !file) { toast('Pehle message likhein ya file lagayein.'); return; }
    var err = validateAttach(file);
    if (err) { toast(err); return; }
    // Instant Send: box foran saaf aur bubble foran screen par —
    // server ka jawab peeche aata rahega, Send rukega nahi.
    state.inboxDraft = '';
    state.inboxFile = null;
    if (ta) { ta.value = ''; autoGrowComposer(); syncComposerButtons(); }
    var temp = addOptimisticWa(to, file ? {
      type: file.type === 'application/pdf' ? 'document' : 'image',
      body: text || file.name, mediaName: file.name, mediaMime: file.type,
      localBlob: file,
    } : { type: 'text', body: text });
    temp.clientMsgId = 'c' + Date.now() + Math.random().toString(36).slice(2, 9);
    var focusBox = $('wa-composer-text');
    if (focusBox) focusBox.focus();
    try {
      if (file) {
        var fd = new FormData();
        fd.append('to', to);
        fd.append('caption', text);
        fd.append('file', file, file.name);
        fd.append('clientMsgId', temp.clientMsgId);
        await apiForm('/api/wa-reply-media', fd);
      } else {
        await api('/api/wa-reply', { method: 'POST', tries: 3, timeoutMs: 20000, body: { to: to, text: text, clientMsgId: temp.clientMsgId } });
      }
      markOptimisticSent(temp);
      state.inboxScrollBottom = true;
      // Poori list dobara load nahi — sirf khuli chat peeche se
      // refresh, button/box is ka intezar nahi karte.
      refreshOpenThread().then(function (changed) {
        if (changed && !userBusyInInbox()) renderInbox();
      }).catch(function () {});
      pollInbox();
    } catch (e) {
      var rt = $('wa-composer-text');
      var boxBusy = !!((rt && rt.value.trim()) || state.inboxFile);
      if (!boxBusy && state.openThread === to) {
        // Fail ho to likha hua aur file wapas, dobara bhej sakain.
        removeOptimisticWa(temp);
        state.inboxDraft = text;
        state.inboxFile = file;
        renderInbox();
        var rt2 = $('wa-composer-text');
        if (rt2) { rt2.value = text; autoGrowComposer(); syncComposerButtons(); rt2.focus(); }
      } else {
        // Doosra message likhna shuru kar diya ho to usay na chhedein;
        // fail wala bubble laal nishan ke saath wahin rahega.
        markOptimisticFailed(temp, e);
      }
      if (e.message !== 'unauthorized') toast(e.message);
    }
  }

  // ---------- Voice message (Ali, 23 Dec 2026) ------------------------------
  // Mic dabayein -> record shuru (timer + cancel/send), send dabayein ->
  // worker ke zariye WhatsApp audio message. Browser jo format de
  // (ogg/opus, mp4, ya webm) wahi jata hai; ogg/opus par WhatsApp mein
  // asal voice-note jaisa dikhta hai, baqi audio ki tarah play hota hai.
  var waRecorder = null, waRecordStream = null, waRecordChunks = [];
  var waRecordTimer = null, waRecordStart = 0, waRecordSend = false;
  var waRecordPaused = false, waRecordPauseStart = 0, waRecordPausedMs = 0;
  var waNativeRecording = false;
  var waWaveCtx = null, waWaveAnalyser = null, waWaveRaf = null, waWaveLevels = [], waWaveLast = 0;
  var WA_RECORD_MAX_MS = 5 * 60 * 1000;

  function pickRecordMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    // mp4 SAB SE AAKHIR: PC Chrome ka mp4 WhatsApp pehchanta nahi
    // (code 131053 octet-stream, 25 Dec 2026). webm pehle taake
    // ogg/opus mein badal kar bheja jaye jo WhatsApp leta hai.
    var prefs = ['audio/ogg;codecs=opus', 'audio/ogg', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    for (var i = 0; i < prefs.length; i++) {
      try { if (MediaRecorder.isTypeSupported(prefs[i])) return prefs[i]; } catch (e) {}
    }
    return '';
  }

  function recordExt(mime) {
    if (/ogg/.test(mime)) return 'ogg';
    if (/mp4|m4a/.test(mime)) return 'm4a';
    if (/webm/.test(mime)) return 'webm';
    return 'audio';
  }

  function fmtRecordTime(ms) {
    var s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function setRecordUi(on) {
    var row = $('wa-composer-row'), rec = $('wa-record-row');
    if (row) row.hidden = on;
    if (rec) rec.hidden = !on;
    var chip = $('wa-file-chip');
    if (chip && on) chip.hidden = true;
  }

  // Live waveform: bolne par line ki lakeerein moti/oonchi, khamoshi
  // par choti — WhatsApp jaisa, taake pata chale recording ho rahi
  // hai aur awaz ja rahi hai (Ali, 23 Dec 2026).
  // RMS (0..1) -> waveform bar ki oonchai (0.04..1). Khamoshi par
  // choti lakeer, zor se bolne par poori oonchi.
  function waveLevel(rms) {
    return Math.min(1, Math.max(0.04, rms * 3.2 + 0.04));
  }

  function drawWave() {
    var cv = $('wa-record-wave');
    if (!cv || !cv.getContext) return;
    var g = cv.getContext('2d');
    var W = cv.width, H = cv.height;
    g.clearRect(0, 0, W, H);
    var bars = 40, bw = W / bars;
    for (var i = 0; i < bars; i++) {
      var lvl = waWaveLevels[waWaveLevels.length - bars + i];
      if (lvl == null) lvl = 0.04;
      var h = Math.max(3, Math.min(H - 2, lvl * H));
      g.fillStyle = waRecordPaused ? '#b0bec5' : '#00a884';
      var x = i * bw + bw * 0.25, w = bw * 0.5, y = (H - h) / 2;
      g.beginPath();
      if (g.roundRect) g.roundRect(x, y, w, h, w / 2); else g.rect(x, y, w, h);
      g.fill();
    }
  }

  function waveLoop(ts) {
    if (!waRecorder) return;
    waWaveRaf = requestAnimationFrame(waveLoop);
    if (ts - waWaveLast < 60) return;
    waWaveLast = ts;
    var level = 0.04;
    if (waWaveAnalyser && !waRecordPaused) {
      var buf = new Uint8Array(waWaveAnalyser.fftSize);
      waWaveAnalyser.getByteTimeDomainData(buf);
      var sum = 0;
      for (var i = 0; i < buf.length; i++) { var d = (buf[i] - 128) / 128; sum += d * d; }
      level = waveLevel(Math.sqrt(sum / buf.length));
    }
    waWaveLevels.push(level);
    if (waWaveLevels.length > 120) waWaveLevels.shift();
    drawWave();
  }

  function startWave(stream) {
    waWaveLevels = [];
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      waWaveCtx = new AC();
      if (waWaveCtx.state === 'suspended') waWaveCtx.resume();
      var src = waWaveCtx.createMediaStreamSource(stream);
      waWaveAnalyser = waWaveCtx.createAnalyser();
      waWaveAnalyser.fftSize = 512;
      src.connect(waWaveAnalyser);
    } catch (e) { waWaveAnalyser = null; }
    waWaveLast = 0;
    waWaveRaf = requestAnimationFrame(waveLoop);
  }

  function stopWave() {
    if (waWaveRaf) { cancelAnimationFrame(waWaveRaf); waWaveRaf = null; }
    waWaveAnalyser = null;
    if (waWaveCtx) { try { waWaveCtx.close(); } catch (e) {} waWaveCtx = null; }
  }

  function recordElapsedMs() {
    var paused = waRecordPausedMs + (waRecordPaused ? Date.now() - waRecordPauseStart : 0);
    return Date.now() - waRecordStart - paused;
  }

  function toggleWaRecordPause() {
    if (waNativeRecording) {
      try { window.MrInsuranceApp.toggleVoicePause(); } catch (e) {}
      waRecordPaused = !waRecordPaused;
      var b = $('wa-record-pause'), l = $('wa-record-label');
      if (b) { b.innerHTML = waRecordPaused ? WA_ICON.play : WA_ICON.pause; b.title = waRecordPaused ? 'Dobara shuru karein' : 'Rokain'; }
      if (l) l.textContent = waRecordPaused ? 'Ruka hua hai' : 'Recording… bolain';
      drawWave();
      return;
    }
    if (!waRecorder) return;
    var btn = $('wa-record-pause'), label = $('wa-record-label');
    try {
      if (!waRecordPaused && waRecorder.state === 'recording' && waRecorder.pause) {
        waRecorder.pause();
        waRecordPaused = true;
        waRecordPauseStart = Date.now();
        if (btn) { btn.innerHTML = WA_ICON.play; btn.title = 'Dobara shuru karein'; }
        if (label) label.textContent = 'Ruka hua hai';
        drawWave();
      } else if (waRecordPaused && waRecorder.state === 'paused' && waRecorder.resume) {
        waRecorder.resume();
        waRecordPausedMs += Date.now() - waRecordPauseStart;
        waRecordPaused = false;
        if (btn) { btn.innerHTML = WA_ICON.pause; btn.title = 'Rokain'; }
        if (label) label.textContent = 'Recording… bolain';
      }
    } catch (e) { toast('Recording rokna is browser mein nahi chalta.'); }
  }

  function stopRecordTracks() {
    stopWave();
    waRecordPaused = false; waRecordPausedMs = 0;
    if (waRecordTimer) { clearInterval(waRecordTimer); waRecordTimer = null; }
    if (waRecordStream) {
      waRecordStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
      waRecordStream = null;
    }
    waRecorder = null;
    setRecordUi(false);
    syncComposerButtons();
  }

  // Native voice (app v2.3): app mein getUserMedia bilkul nahi,
  // asal Android recorder file base64 mein yahan deta hai, phir
  // wohi upload flow chalta hai. Browser par purana tareeqa.
  // Native recording bar (v2.4): alag screen nahi — mic dabate hi
  // neeche likhne wali jagah par hi bar aati hai, timer + waveform
  // wahin chalte hain, gol send button dabate hi voice chala jata hai.
  window.__miNativeVoiceState = function (st) {
    if (typeof waNativeStartWatch !== 'undefined' && waNativeStartWatch) {
      clearTimeout(waNativeStartWatch); waNativeStartWatch = null;
    }
    if (st === 'started') {
      waNativeRecording = true; waRecordPaused = false;
      waWaveLevels = []; setRecordUi(true); drawWave();
      var el = $('wa-record-time'); if (el) el.textContent = '0:00';
      var lb = $('wa-record-label'); if (lb) lb.textContent = 'Recording… bolain';
    } else {
      waNativeRecording = false; waRecordPaused = false;
      setRecordUi(false); syncComposerButtons();
    }
  };
  window.__miNativeVoiceTick = function (elapsed, level, paused) {
    if (!waNativeRecording) return;
    var el = $('wa-record-time'); if (el) el.textContent = fmtRecordTime(elapsed);
    waRecordPaused = !!paused;
    waWaveLevels.push(paused ? 0.04 : Math.max(0.04, Math.min(1, level || 0.04)));
    if (waWaveLevels.length > 120) waWaveLevels.shift();
    drawWave();
  };
  window.__miNativeVoice = function (b64, mime) {
    try {
      var bin = atob(b64), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      sendWaVoice(new Blob([bytes], { type: mime || 'audio/mp4' }), mime || 'audio/mp4');
    } catch (e) { toast('Voice nahi bheja ja saka. Dobara koshish karein.'); }
  };

  var waNativeStartWatch = null;
  async function startWaRecording() {
    // Atki hui halat khud saaf (Ali, 25 Dec 2026 raat: voice button
    // press hi nahi hota tha, app band karke kholna parta tha).
    if (waNativeRecording && !($('wa-record-row') && !$('wa-record-row').hidden)) {
      waNativeRecording = false;
    }
    if (waRecorder && waRecorder.state === 'inactive') { stopRecordTracks(); }
    if (waRecorder || waNativeRecording) return;
    if (window.MrInsuranceApp && window.MrInsuranceApp.startVoiceRecord) {
      try {
        window.MrInsuranceApp.startVoiceRecord();
        // Native 'started' na aaye to 2.5 second mein halat reset —
        // button dobara dab sakega, app band nahi karna parega.
        clearTimeout(waNativeStartWatch);
        waNativeStartWatch = setTimeout(function () {
          if (!waNativeRecording) {
            setRecordUi(false); syncComposerButtons();
            toast('Voice shuru nahi hua. Mic dobara dabayein.');
          }
        }, 2500);
        return;
      } catch (e) {}
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast('Is browser mein voice record nahi ho sakta. Chrome istemal karein.');
      return;
    }
    // App mein pehle native mic permission pakki karo. Notification
    // ON honay se mic Allow nahi hota — dono alag ijazatein hain.
    if (window.MrInsuranceApp && window.MrInsuranceApp.micPermission) {
      var mp = '';
      try { mp = window.MrInsuranceApp.micPermission(); } catch (e) {}
      if (mp !== 'granted') {
        try { window.MrInsuranceApp.requestMic(); } catch (e) {}
        toast('Mic ki ijazat chahiye (notification se alag hai). Allow dabayein, phir mic dobara dabayein.');
        return;
      }
    }
    var stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      if (e && e.name === 'NotFoundError') toast('Is device mein mic nahi mila.');
      else if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
        toast(window.MrInsuranceApp ? 'Mic ki ijazat band hai (notification se alag hai). App info > Permissions > Microphone > Allow karein, phir mic dobara dabayein.' : 'Mic ki permission band hai. Browser ki site settings mein mic Allow karein, phir dobara dabayein.');
      } else toast('Mic nahi khula. Dobara koshish karein.');
      return;
    }
    var mime = pickRecordMime();
    var rec;
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (e) {
      stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e2) {} });
      toast('Voice record shuru nahi hua. Dobara koshish karein.');
      return;
    }
    waRecorder = rec;
    waRecordStream = stream;
    waRecordChunks = [];
    waRecordSend = false;
    rec.ondataavailable = function (ev) { if (ev.data && ev.data.size) waRecordChunks.push(ev.data); };
    rec.onerror = function () {
      waRecordSend = false;
      stopRecordTracks();
      toast('Recording ruk gayi. Mic dobara dabayein.');
    };
    rec.onstop = function () {
      var send = waRecordSend;
      var type = (rec.mimeType || mime || 'audio/webm').split(';')[0];
      var blob = new Blob(waRecordChunks, { type: type });
      waRecordChunks = [];
      stopRecordTracks();
      if (send) sendWaVoice(blob, type);
    };
    rec.start(250);
    waRecordStart = Date.now();
    waRecordPaused = false; waRecordPausedMs = 0;
    setRecordUi(true);
    startWave(stream);
    var timeEl = $('wa-record-time');
    if (timeEl) timeEl.textContent = '0:00';
    waRecordTimer = setInterval(function () {
      var elapsed = recordElapsedMs();
      var el = $('wa-record-time');
      if (el) el.textContent = fmtRecordTime(elapsed);
      if (elapsed >= WA_RECORD_MAX_MS) finishWaRecording(true);
    }, 250);
  }

  function finishWaRecording(send) {
    if (waNativeRecording) {
      waNativeRecording = false;
      setRecordUi(false); syncComposerButtons();
      try { window.MrInsuranceApp.stopVoiceRecord(!!send); } catch (e) { toast('Voice nahi bheja ja saka. Dobara koshish karein.'); }
      return;
    }
    if (!waRecorder) return;
    waRecordSend = !!send;
    try { waRecorder.stop(); } catch (e) { stopRecordTracks(); }
  }

  // ---- WebM/Opus -> Ogg/Opus (25 Dec 2026 voice fail fix) ---------------
  // PC Chrome voice audio/webm mein record karta hai. WhatsApp Cloud API
  // webm support NAHI karta (sirf ogg/opus, mp4/aac, mp3, amr) — Meta
  // message le leta hai magar delivery fail ho jati hai aur chat mein
  // laal ! aa jata hai. Codec dono mein Opus hi hai, sirf dabba (container)
  // badalna hai: WebM se Opus packets nikaal kar Ogg dabbe mein daal dein,
  // awaz bilkul waisi ki waisi rehti hai, koi quality nahi girti.
  var OGG_CRC_TABLE = null;
  function oggCrc(bytes) {
    if (!OGG_CRC_TABLE) {
      OGG_CRC_TABLE = [];
      for (var n = 0; n < 256; n++) {
        var r = n << 24;
        for (var k = 0; k < 8; k++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
        OGG_CRC_TABLE[n] = r >>> 0;
      }
    }
    var crc = 0;
    for (var i = 0; i < bytes.length; i++) {
      crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
    }
    return crc >>> 0;
  }

  // Opus packet ki lambai (48kHz samples mein) TOC byte se.
  function opusPacketSamples(pkt) {
    if (!pkt || !pkt.length) return 960;
    var toc = pkt[0], config = toc >> 3, code = toc & 3;
    var frameMs;
    if (config < 12) frameMs = [10, 20, 40, 60][config % 4];
    else if (config < 16) frameMs = [10, 20][config % 2];
    else frameMs = [2.5, 5, 10, 20][config % 4];
    var frames = 1;
    if (code === 1 || code === 2) frames = 2;
    else if (code === 3 && pkt.length > 1) frames = pkt[1] & 0x3f;
    if (!frames) frames = 1;
    return Math.round(frameMs * 48) * frames;
  }

  function oggPage(packets, granule, serial, seq, headerType) {
    var segs = [], bodyLen = 0, i, j;
    for (i = 0; i < packets.length; i++) {
      var len = packets[i].length;
      bodyLen += len;
      while (len >= 255) { segs.push(255); len -= 255; }
      segs.push(len);
    }
    var page = new Uint8Array(27 + segs.length + bodyLen);
    page.set([0x4f, 0x67, 0x67, 0x53, 0, headerType], 0); // OggS, version, type
    var g = granule;
    for (i = 0; i < 8; i++) { page[6 + i] = g % 256; g = Math.floor(g / 256); }
    for (i = 0; i < 4; i++) page[14 + i] = (serial >>> (8 * i)) & 0xff;
    for (i = 0; i < 4; i++) page[18 + i] = (seq >>> (8 * i)) & 0xff;
    page[26] = segs.length;
    page.set(segs, 27);
    var off = 27 + segs.length;
    for (j = 0; j < packets.length; j++) { page.set(packets[j], off); off += packets[j].length; }
    var crc = oggCrc(page);
    for (i = 0; i < 4; i++) page[22 + i] = (crc >>> (8 * i)) & 0xff;
    return page;
  }

  // WebM (EBML) parh kar Opus packets + OpusHead nikaalein.
  function parseWebmOpus(buf) {
    var d = new Uint8Array(buf), pos = 0;
    function readId() {
      if (pos >= d.length) return 0;
      var first = d[pos], len = 1, mask = 0x80;
      while (len <= 4 && !(first & mask)) { len++; mask >>= 1; }
      if (len > 4 || pos + len > d.length) return 0;
      var id = 0;
      for (var i = 0; i < len; i++) id = id * 256 + d[pos + i];
      pos += len;
      return id;
    }
    function readSize() {
      if (pos >= d.length) return -1;
      var first = d[pos], len = 1, mask = 0x80;
      while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
      if (len > 8 || pos + len > d.length) return -1;
      var val = first & (mask - 1), unknown = val === mask - 1;
      for (var i = 1; i < len; i++) {
        val = val * 256 + d[pos + i];
        if (d[pos + i] !== 0xff) unknown = false;
      }
      pos += len;
      return unknown ? -1 : val;
    }
    function readUint(end) {
      var v = 0;
      while (pos < end) { v = v * 256 + d[pos]; pos++; }
      return v;
    }
    var opusHead = null, channels = 1, packets = [], codecOk = false;
    // Master elements jin ke andar utarna hai.
    var masters = { 0x1a45dfa3: 1, 0x18538067: 1, 0x1549a966: 1, 0x1654ae6b: 1, 0xae: 1, 0x1f43b675: 1, 0xa0: 1 };
    function parseBlock(start, end) {
      var p = start;
      if (p >= end) return;
      var first = d[p], len = 1, mask = 0x80;
      while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
      p += len + 2; // track number + timecode
      if (p > end) return;
      var flags = d[p]; p++;
      var lacing = (flags >> 1) & 3;
      if (!lacing) {
        if (p < end) packets.push(d.slice(p, end));
        return;
      }
      if (p >= end) return;
      var count = d[p] + 1; p++;
      var sizes = [], i, s;
      if (lacing === 1) { // Xiph lacing
        for (i = 0; i < count - 1; i++) {
          s = 0;
          while (p < end) { var b = d[p]; p++; s += b; if (b < 255) break; }
          sizes.push(s);
        }
      } else if (lacing === 2) { // fixed lacing
        var each = Math.floor((end - p) / count);
        for (i = 0; i < count - 1; i++) sizes.push(each);
      } else { // EBML lacing
        function vint(signed) {
          if (p >= end) return 0;
          var f = d[p], l = 1, m = 0x80;
          while (l <= 8 && !(f & m)) { l++; m >>= 1; }
          var v = f & (m - 1);
          for (var j = 1; j < l; j++) v = v * 256 + d[p + j];
          p += l;
          if (signed) v -= Math.pow(2, 7 * l - 1) - 1;
          return v;
        }
        s = vint(false); sizes.push(s);
        for (i = 1; i < count - 1; i++) { s += vint(true); sizes.push(s); }
      }
      for (i = 0; i < sizes.length; i++) {
        if (p + sizes[i] > end) return;
        packets.push(d.slice(p, p + sizes[i]));
        p += sizes[i];
      }
      if (p < end) packets.push(d.slice(p, end));
    }
    function walk(end) {
      while (pos < end) {
        var id = readId();
        if (!id) return;
        var size = readSize();
        var elemEnd = size < 0 ? end : Math.min(end, pos + size);
        if (masters[id]) {
          walk(elemEnd);
          pos = elemEnd;
        } else if (id === 0x86) { // CodecID
          var codec = '';
          for (var i = pos; i < elemEnd; i++) codec += String.fromCharCode(d[i]);
          if (codec === 'A_OPUS') codecOk = true;
          pos = elemEnd;
        } else if (id === 0x63a2) { // CodecPrivate = OpusHead
          opusHead = d.slice(pos, elemEnd);
          pos = elemEnd;
        } else if (id === 0x9f) { // Channels
          channels = readUint(elemEnd) || 1;
          pos = elemEnd;
        } else if (id === 0xa3 || id === 0xa1) { // SimpleBlock / Block
          parseBlock(pos, elemEnd);
          pos = elemEnd;
        } else {
          pos = elemEnd;
        }
      }
    }
    walk(d.length);
    if (!codecOk || !packets.length) return null;
    if (!opusHead || opusHead.length < 19 ||
        String.fromCharCode.apply(null, opusHead.slice(0, 8)) !== 'OpusHead') {
      opusHead = new Uint8Array(19);
      opusHead.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, channels, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]);
    }
    return { opusHead: opusHead, packets: packets };
  }

  // WebM blob -> Ogg/Opus blob. Na ho sake to null.
  async function webmToOggOpus(blob) {
    try {
      var parsed = parseWebmOpus(await blob.arrayBuffer());
      if (!parsed) return null;
      var serial = (Math.random() * 0xffffffff) >>> 0;
      var seq = 0, pages = [];
      pages.push(oggPage([parsed.opusHead], 0, serial, seq++, 2));
      var vendor = 'Mr Insurance';
      var tags = new Uint8Array(8 + 4 + vendor.length + 4);
      tags.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
      tags[8] = vendor.length;
      for (var i = 0; i < vendor.length; i++) tags[12 + i] = vendor.charCodeAt(i);
      pages.push(oggPage([tags], 0, serial, seq++, 0));
      var granule = 0, batch = [], batchSamples = 0;
      for (var j = 0; j < parsed.packets.length; j++) {
        var pkt = parsed.packets[j];
        var samples = opusPacketSamples(pkt);
        batch.push(pkt);
        batchSamples += samples;
        granule += samples;
        var last = j === parsed.packets.length - 1;
        if (batch.length >= 50 || batchSamples >= 48000 || last) {
          pages.push(oggPage(batch, granule, serial, seq++, last ? 4 : 0));
          batch = []; batchSamples = 0;
        }
      }
      return new Blob(pages, { type: 'audio/ogg' });
    } catch (e) {
      return null;
    }
  }

  async function sendWaVoice(blob, type) {
    var to = state.openThread;
    if (!to) return;
    if (!blob || blob.size < 1000) { toast('Voice bohat choti hai. Thoda lamba bol kar bhejein.'); return; }
    var temp = addOptimisticWa(to, {
      type: 'audio', body: '[audio]', mediaName: 'voice-message.' + recordExt(type),
      mediaMime: type || blob.type || 'audio/mp4', localBlob: blob,
    });
    // PC Chrome webm deta hai jo WhatsApp nahi leta (laal ! aa jata
    // tha) — ogg/opus mein badal kar bhejein (25 Dec 2026 fix).
    // Naam par bharosa nahi, asal bytes dekhein: EBML nishan = webm
    // chahe type mp4 likha ho (131053 ki asal wajah yehi thi).
    var head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    var isWebm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    if (isWebm || /webm/.test(type || '')) {
      var ogg = await webmToOggOpus(blob);
      if (!ogg) {
        markOptimisticFailed(temp, new Error('Voice nahi bheja ja saka. Page refresh karke dobara record karein.'));
        toast('Voice nahi bheja ja saka. Page refresh karke dobara record karein.');
        return;
      }
      blob = ogg; type = 'audio/ogg';
    }
    try {
      // Aik hi koshish (29 Dec 2026 raat): worker voice store karke
      // foran jawab deta hai aur Meta send peeche retry karta hai.
      // Yahan dobara upload karne se wohi voice do dafa ja sakti thi
      // aur slow Meta par generic 'Network masla' aata tha.
      var fd = new FormData();
      fd.append('to', to);
      fd.append('caption', '');
      fd.append('file', blob, 'voice-message.' + recordExt(type));
      fd.append('clientMsgId', 'c' + Date.now() + Math.random().toString(36).slice(2, 9));
      await apiForm('/api/wa-reply-media', fd);
      markOptimisticSent(temp);
      state.inboxScrollBottom = true;
      refreshOpenThread().then(function (changed) {
        if (changed && !userBusyInInbox()) renderInbox();
      }).catch(function () {});
      pollInbox();
    } catch (e) {
      markOptimisticFailed(temp, e);
      if (e.message !== 'unauthorized') toast(e.message);
    } finally {
      syncComposerButtons();
    }
  }

  // Office location aik tap par (Ali, 23 Dec 2026): pin menu se
  // "Office location bhejein" — client ko naam + Maps link jata hai,
  // chat mein professional location card dikhta hai.
  async function sendWaLocation() {
    var to = state.openThread;
    if (!to) return;
    var temp = addOptimisticWa(to, {
      type: 'location',
      body: '📍 Location: State Life Saudabad Malir Area Office\nKarachi\n' +
        'https://www.google.com/maps/search/?api=1&query=State+Life+Saudabad+Malir+Area+Office+Karachi',
    });
    try {
      await api('/api/wa-reply-location', { method: 'POST', body: { to: to } });
      markOptimisticSent(temp);
      state.inboxScrollBottom = true;
      refreshOpenThread().then(function (changed) {
        if (changed && !userBusyInInbox()) renderInbox();
      }).catch(function () {});
      pollInbox();
    } catch (e) {
      markOptimisticFailed(temp, e);
      if (e.message !== 'unauthorized') toast(e.message);
    }
  }

  function fillSrSelects() {
    var filter = $('client-sr-filter');
    var current = filter.value;
    filter.innerHTML = '<option value="">Sab SRs</option>' +
      state.srs.map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + '</option>'; }).join('');
    filter.value = current;
    var formSel = $('f-sr');
    // SRs only ever add clients under themselves.
    var opts = isSr() && state.me
      ? state.srs.filter(function (s) { return s.id === state.me.srId; })
      : state.srs;
    formSel.innerHTML = opts.map(function (s) {
      return '<option value="' + s.id + '">' + esc(s.name) + '</option>';
    }).join('');
  }

  // ---------- rendering -----------------------------------------------------

  function srById(id) {
    for (var i = 0; i < state.srs.length; i++) if (state.srs[i].id === id) return state.srs[i];
    return { id: id, name: '', phone: '' };
  }

  function dueText(c) {
    var today = state.dashboard ? state.dashboard.today : todayLocal();
    var d = daysBetween(today, c.nextDueDate);
    if (d < 0) return { text: (-d) + ' din late', cls: 'overdue' };
    if (d === 0) return { text: 'Aaj due hai', cls: 'due-today' };
    if (d === 1) return { text: 'Kal due hai', cls: 'upcoming' };
    return { text: d + ' din reh gaye', cls: 'upcoming' };
  }

  function clientCardHTML(c, opts) {
    opts = opts || {};
    var b = bucketFor(c.nextDueDate, state.dashboard ? state.dashboard.today : todayLocal());
    var dt = dueText(c);
    var sr = srById(c.srId);
    var link = waLink(c.phone, reminderMessage(c, messageSender()));
    var srLink = sr.phone ? waLink(sr.phone, srAlertMessage(sr, c)) : '';
    var html = '<article class="client-card ' + b + '">' +
      '<h3>' + esc(c.name) + '</h3>' +
      '<p class="client-meta">SR: ' + esc(sr.name) +
      (c.policyNo ? ' &nbsp;•&nbsp; Policy: ' + esc(c.policyNo) : '') +
      (c.planName ? ' &nbsp;•&nbsp; Plan: ' + esc(c.planName) : '') + '</p>' +
      '<p class="client-meta">Phone: ' + (c.phone ? esc(c.phone) : '— number nahi hai') +
      ' &nbsp;•&nbsp; ' + esc(freqLabel(c.frequency)) + '</p>' +
      '<p class="client-amount">' + esc(fmtRs(c.premiumAmount)) + '</p>' +
      '<p class="due-line ' + dt.cls + '">Due: ' + esc(fmtDate(c.nextDueDate)) + ' — ' + esc(dt.text) + '</p>' +
      '<div class="card-actions">';
    if (link) {
      html += '<button class="btn btn-small btn-whatsapp" data-act="remind" data-id="' + c.id + '">WhatsApp Reminder</button>';
    } else {
      html += '<button class="btn btn-small btn-whatsapp" disabled>WhatsApp Reminder</button>';
    }
    html += '<button class="btn btn-small btn-paid" data-act="paid" data-id="' + c.id + '">Ada Ho Gaya</button>';
    // "SR ko Batayein" is the admin's job — SRs never see it (they ARE the SR).
    if (srLink && !isSr()) {
      html += '<button class="btn btn-small" data-act="sr-alert" data-id="' + c.id + '">SR ko Batayein</button>';
    }
    if (opts.manage) {
      html += '<button class="btn btn-small" data-act="edit" data-id="' + c.id + '">Edit</button>' +
        '<button class="btn btn-small btn-danger" data-act="delete" data-id="' + c.id + '">Delete</button>';
    }
    html += '</div>';
    if (!link) html += '<p class="hint">Client ka number nahi hai — reminder nahi bheja ja sakta. Number add karein.</p>';
    if (!sr.phone && !isSr()) html += '<p class="hint">SR ka number nahi hai — “SR ko Batayein” ke liye SR Team tab mein number add karein.</p>';
    html += '</article>';
    return html;
  }

  function renderAaj() {
    var dash = state.dashboard;
    if (!dash) return;
    var c = dash.counts;
    $('aaj-summary').innerHTML =
      '<div class="summary-card red"><div class="num">' + c.overdue + '</div><div class="lbl">Late clients • ' + esc(fmtRs(c.overdueAmount)) + '</div></div>' +
      '<div class="summary-card amber"><div class="num">' + c.dueToday + '</div><div class="lbl">Aaj due • ' + esc(fmtRs(c.dueTodayAmount)) + '</div></div>' +
      '<div class="summary-card green"><div class="num">' + c.upcoming7 + '</div><div class="lbl">Agle 7 din • ' + esc(fmtRs(c.upcoming7Amount)) + '</div></div>' +
      '<div class="summary-card"><div class="num">' + c.totalClients + '</div><div class="lbl">Kul clients</div></div>';
    // Saal ka business = us saal mein ada hui har qist (renewal bhi).
    // 2025 ki Takaful policy 2026 mein chali to us ki 2026 wali qistein
    // 2026 ke box mein aayengi. Qist tab count hoti hai jab woh next due
    // date se pehle ki ho, yaani Ada Ho Gaya ke baad due date aage badh
    // gayi ho. Aane wale saal ka box nahi banta; woh saal aane par
    // qistein khud usi saal ke box mein judti jayengi.
    var years = {};
    var currentYear = new Date().getFullYear();
    function yearBox(y) {
      if (!years[y]) years[y] = { n: 0, amt: 0, tak: 0, conv: 0 };
      return years[y];
    }
    (state.clients || []).forEach(function (cl) {
      var comm = cl.commencement || '';
      var commYear = parseInt(comm.slice(0, 4), 10);
      var commMonth = parseInt(comm.slice(5, 7), 10);
      var commDay = comm.slice(8, 10) || '01';
      if (!commYear || !commMonth) return;
      yearBox(Math.min(commYear, currentYear)).n++;
      var stepMonths = cl.frequency === 'monthly' ? 1
        : cl.frequency === 'quarterly' ? 3
        : cl.frequency === 'half-yearly' ? 6 : 12;
      var stopped = /mazhar ali alam|amir hassan|omar khan|mozzam|sumera/i.test(cl.name || '');
      var isTakaful = String(cl.policyNo || '').indexOf('1225') === 0
        || /takaful/i.test(cl.planName || '');
      var monthIndex = commYear * 12 + (commMonth - 1);
      var firstYearEnd = monthIndex + 12;
      while (monthIndex < firstYearEnd) {
        var y = Math.floor(monthIndex / 12);
        if (y > currentYear) break;
        var m = (monthIndex % 12) + 1;
        var instDate = y + '-' + (m < 10 ? '0' : '') + m + '-' + commDay;
        if (stopped && y >= 2026) break;
        if (cl.nextDueDate && instDate >= cl.nextDueDate) break;
        if (!cl.nextDueDate && instDate > (dash.today || todayLocal())) break;
        var box = yearBox(y);
        box.amt += (cl.premiumAmount || 0);
        if (isTakaful) box.tak += (cl.premiumAmount || 0);
        else box.conv += (cl.premiumAmount || 0);
        monthIndex += stepMonths;
      }
    });
    $('aaj-summary').innerHTML += Object.keys(years).sort().map(function (y) {
      return '<div class="summary-card" data-year="' + y + '" style="cursor:pointer"><div class="num">' + y + '</div><div class="lbl">' + years[y].n + ' naye clients \u2022 Kul ' + esc(fmtRs(years[y].amt)) + '<br>Takaful ' + esc(fmtRs(years[y].tak)) + ' \u2022 Conventional ' + esc(fmtRs(years[y].conv)) + '</div></div>';
    }).join('');
    $('header-date').textContent = 'Aaj: ' + fmtDate(dash.today);
    var sections = [['list-overdue', dash.due.overdue], ['list-due-today', dash.due.dueToday], ['list-upcoming', dash.due.upcoming7]];
    sections.forEach(function (pair) {
      var el = $(pair[0]);
      var list = pair[1];
      el.innerHTML = list.length
        ? list.map(function (cl) { return clientCardHTML(cl); }).join('')
        : '<p class="empty">Koi client nahi hai.</p>';
    });
  }

  function renderClients() {
    var q = ($('client-search').value || '').toLowerCase();
    var srFilter = $('client-sr-filter').value;
    var list = state.clients.filter(function (c) {
      if (state.yearFilter) { var yy=(c.commencement||c.nextDueDate||'').slice(0,4); if (yy > String(new Date().getFullYear())) yy=String(new Date().getFullYear()); if (yy !== state.yearFilter) return false; }
      if (srFilter && String(c.srId) !== srFilter) return false;
      if (!q) return true;
      return (c.name + ' ' + (c.policyNo || '') + ' ' + (c.phone || '')).toLowerCase().indexOf(q) !== -1;
    });
    $('clients-count').innerHTML = list.length + ' clients dikhaye ja rahe hain (kul ' + state.clients.length + ')' + (state.yearFilter ? ' <button class="btn btn-small" id="year-back">\u2190 Wapas</button>' : '');
    $('list-clients').innerHTML = list.length
      ? list.map(function (c) { return clientCardHTML(c, { manage: true }); }).join('')
      : '<p class="empty">Koi client nahi mila.</p>';
  }

  function renderTeam() {
    var dash = state.dashboard;
    var today = dash ? dash.today : todayLocal();
    $('list-srs').innerHTML = state.srs.map(function (sr) {
      var dueClients = state.clients.filter(function (c) {
        return c.srId === sr.id && bucketFor(c.nextDueDate, today) !== 'later';
      });
      var note = '';
      if (sr.id === 7) note = '<p class="hint">Irtiza Haider aap khud hain — in ke clients ke reminder aap ke number (' + OWNER_PHONE + ') se jayenge.</p>';
      var html = '<article class="sr-card"><h3>' + esc(sr.name) + '</h3>' +
        '<p class="client-meta">Phone: ' + (sr.phone ? esc(sr.phone) : '— number nahi hai') + '</p>' +
        '<div class="sr-stats"><span>Clients: <b>' + sr.clientCount + '</b></span>' +
        '<span>Due: <b>' + sr.dueCount + '</b></span>' +
        '<span>Late: <b>' + sr.overdueCount + '</b></span>' +
        '<span>Due raqam: <b>' + esc(fmtRs(sr.dueAmount)) + '</b></span></div>' +
        '<div class="card-actions">' +
        '<button class="btn btn-small btn-whatsapp" data-sr-alert-all="' + sr.id + '"' +
        (sr.phone && dueClients.length ? '' : ' disabled') + '>Sab Due Clients ka Alert Bhejein</button></div>' +
        '<div class="sr-phone-row"><input type="tel" placeholder="SR ka number (03xx-xxxxxxx)" value="' + esc(sr.phone || '') + '" data-sr-phone="' + sr.id + '">' +
        '<button class="btn btn-small" data-sr-save-phone="' + sr.id + '">Number Save Karein</button></div>';
      // Admin-controlled auto leads (added 11 Dec 2026): which SRs get
      // auto-assigned interested leads, and where their WhatsApp alert
      // goes. Ali (id 1) is never auto-assigned — he sees everything.
      if (sr.id !== 1) {
        html += '<div class="sr-phone-row"><label><input type="checkbox" data-lead-auto="' + sr.id + '"' + (sr.autoEnabled ? ' checked' : '') + '> Auto lead — interested leads is SR ko bhi milenge</label></div>' +
          '<div class="sr-phone-row"><input type="tel" placeholder="WhatsApp number (lead alert) — 03xx-xxxxxxx" value="' + esc(sr.waNumber || '') + '" data-sr-wa="' + sr.id + '">' +
          '<button class="btn btn-small" data-sr-save-wa="' + sr.id + '">Alert Number Save Karein</button></div>' +
          '<p class="hint">Lead milte hi is SR ko WhatsApp alert jayega (template, lagbhag Rs 4). Number khali ho to alert nahi jayega — lead phir bhi milega.</p>' +
          '<div class="sr-phone-row"><input type="password" placeholder="SR ka login code (dobara set karein)" autocomplete="new-password" data-sr-code="' + sr.id + '">' +
          '<button class="btn btn-small" data-sr-set-code="' + sr.id + '">Login Code Set Karein</button></div>' +
          '<p class="hint">Code yahin likh kar set kar dein — SR isi code se login karega. Purana code bhi dobara laga sakte hain.</p>';
      }
      html += note + '</article>';
      return html;
    }).join('');
  }

  function renderHistory() {
    var el = $('list-history');
    if (!state.history.length) { el.innerHTML = '<p class="empty">Abhi koi record nahi hai.</p>'; return; }
    var boxes = {}, titles = {};
    state.history.forEach(function (h) {
      // One box per client policy, whatever the record type (reminder,
      // premium paid, SR alert) — payment ke baad poora box delete hota hai.
      var pol = (h.detail.match(/\(policy ([0-9]+)\)/) || [])[1];
      var key = pol ? 'policy ' + pol : h.detail.replace(/, Rs [0-9]+.*/, '');
      if (!boxes[key]) { boxes[key] = []; titles[key] = h.detail.replace(/, Rs [0-9]+.*/, ''); }
      boxes[key].push(h);
    });
    el.innerHTML = Object.keys(boxes).map(function (key) {
      var items = boxes[key];
      var open = state.histOpen === key;
      return '<div class="history-item"><div data-hist-open="' + esc(key) + '" style="cursor:pointer"><b>' + esc(titles[key]) + '</b> \u2014 ' + items.length + ' dafa</div>' +
        '<div><button class="btn btn-small" data-hist-del="' + esc(key) + '">History Delete</button></div>' +
        (open ? items.map(function (h) { return '<div>' + esc(h.detail) + '</div><time>' + esc((h.createdAt||'').replace('T',' ').slice(0,16)) + '</time>'; }).join('') : '') + '</div>';
    }).join('');
  }

  function render() {
    renderAaj();
    renderClients();
    renderTeam();
  }

  // Android app ka back button (Ali, 24 Dec 2026): chat khuli ho to
  // list par wapas, doosri tab par ho to Aaj par, warna false (app
  // minimize hoga, band nahi).
  window.__miHandleBack = function () {
    if (state.openThread) {
      state.openThread = null;
      state.inboxSelectMode = false;
      state.inboxDraft = '';
      state.inboxFile = null;
      state.threadMessages = [];
      state.threadMeta = null;
      state.threadHasMore = false;
      renderInbox();
      return true;
    }
    if (state.tab !== 'aaj') { switchTab('aaj'); return true; }
    return false;
  };

  function switchTab(name) {
    // SRs have no SR Team tab — never let them open it.
    if (name === 'team' && isSr()) name = 'aaj';
    state.tab = name;
    document.body.classList.toggle('wa-inbox-active', name === 'inbox');

    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.dataset.tab === name);
    });
    ['aaj', 'clients', 'team', 'history', 'inbox'].forEach(function (n) {
      $('tab-' + n).hidden = n !== name;
    });
    if (name === 'history') loadHistory().catch(function (e) { if (e.message !== 'unauthorized' && !(isNetworkErr(e) && state.history.length)) toast(e.message); });
    if (name === 'inbox') loadInbox().catch(function (e) { if (e.message !== 'unauthorized' && !(isNetworkErr(e) && state.conversations.length)) toast(e.message); });
  }

  // ---------- actions -------------------------------------------------------

  function findClient(id) {
    for (var i = 0; i < state.clients.length; i++) if (state.clients[i].id === id) return state.clients[i];
    return null;
  }

  async function doRemind(id) {
    var c = findClient(id);
    if (!c) return;
    var link = waLink(c.phone, reminderMessage(c, messageSender()));
    if (!link) { toast('Client ka number nahi hai.'); return; }
    window.open(link, '_blank');
    try { await api('/api/clients/' + id + '/reminded', { method: 'POST' }); } catch (e) { /* log failure is non-fatal */ }
    toast('Reminder khul gaya — WhatsApp mein Send dabayein.');
  }

  async function doSrAlert(id) {
    // Admin-only action; the button is hidden for SRs, but guard anyway.
    if (isSr()) return;
    var c = findClient(id);
    if (!c) return;
    var sr = srById(c.srId);
    var link = sr.phone ? waLink(sr.phone, srAlertMessage(sr, c)) : '';
    if (!link) { toast('SR ka number nahi hai.'); return; }
    window.open(link, '_blank');
    try { await api('/api/clients/' + id + '/sr-alert', { method: 'POST' }); } catch (e) { /* non-fatal */ }
    toast('SR alert khul gaya — WhatsApp mein Send dabayein.');
  }

  async function doSrBulkAlert(srId) {
    // Admin-only action; the button is hidden for SRs, but guard anyway.
    if (isSr()) return;
    var sr = srById(srId);
    var today = state.dashboard ? state.dashboard.today : todayLocal();
    var dueClients = state.clients.filter(function (c) {
      return c.srId === srId && bucketFor(c.nextDueDate, today) !== 'later';
    });
    if (!sr.phone || !dueClients.length) return;
    var link = waLink(sr.phone, srBulkAlertMessage(sr, dueClients));
    window.open(link, '_blank');
    for (var i = 0; i < dueClients.length; i++) {
      try { await api('/api/clients/' + dueClients[i].id + '/sr-alert', { method: 'POST' }); } catch (e) { /* non-fatal */ }
    }
    toast(dueClients.length + ' due clients ka alert SR ko bhejne ke liye khul gaya.');
  }

  async function doPaid(id) {
    var c = findClient(id);
    if (!c) return;
    if (!window.confirm(c.name + ' ki premium Rs ' + Number(c.premiumAmount).toLocaleString('en-US') + ' ada ho gayi? Agli due date aage barh jayegi.')) return;
    try {
      var res = await api('/api/clients/' + id + '/paid', { method: 'POST' });
      toast('Ada ho gaya — agli due: ' + fmtDate(res.nextDueDate));
      await loadAll();
    } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
  }

  async function doDelete(id) {
    var c = findClient(id);
    if (!c) return;
    if (!window.confirm('Kya ' + c.name + ' (policy ' + (c.policyNo || '') + ') ko delete karna hai?')) return;
    try {
      await api('/api/clients/' + id, { method: 'DELETE' });
      toast('Client delete ho gaya.');
      await loadAll();
    } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
  }

  // ---------- client form ---------------------------------------------------

  function openClientForm(client) {
    $('client-form-error').hidden = true;
    if (client) {
      $('client-modal-title').textContent = 'Client Edit Karein';
      $('f-id').value = client.id;
      $('f-name').value = client.name;
      $('f-phone').value = client.phone || '';
      $('f-policy').value = client.policyNo || '';
      $('f-plan').value = client.planName || '';
      $('f-premium').value = client.premiumAmount;
      $('f-frequency').value = client.frequency;
      $('f-due').value = client.nextDueDate;
      $('f-sr').value = String(client.srId);
    } else {
      $('client-modal-title').textContent = 'Naya Client';
      $('client-form').reset();
      $('f-id').value = '';
      $('f-frequency').value = 'yearly';
    }
    $('client-modal').hidden = false;
    $('f-name').focus();
  }

  function closeClientForm() { $('client-modal').hidden = true; }

  async function saveClientForm(ev) {
    ev.preventDefault();
    var err = $('client-form-error');
    var body = {
      name: $('f-name').value.trim(),
      phone: $('f-phone').value.trim(),
      policyNo: $('f-policy').value.trim(),
      planName: $('f-plan').value.trim(),
      premiumAmount: parseInt($('f-premium').value, 10),
      frequency: $('f-frequency').value,
      nextDueDate: $('f-due').value,
      srId: parseInt($('f-sr').value, 10),
    };
    if (!body.name) { err.textContent = 'Client ka naam zaroori hai.'; err.hidden = false; return; }
    if (!body.nextDueDate) { err.textContent = 'Next due date zaroori hai.'; err.hidden = false; return; }
    if (!(body.premiumAmount >= 0)) { err.textContent = 'Premium 0 ya zyada hona chahiye.'; err.hidden = false; return; }
    var id = $('f-id').value;
    try {
      if (id) {
        await api('/api/clients/' + id, { method: 'PUT', body: body });
        toast('Client update ho gaya.');
      } else {
        await api('/api/clients', { method: 'POST', body: body });
        toast('Naya client add ho gaya.');
      }
      closeClientForm();
      await loadAll();
    } catch (e) {
      if (e.message === 'unauthorized') return;
      err.textContent = e.message;
      err.hidden = false;
    }
  }

  // ---------- events --------------------------------------------------------

  function bindEvents() {
    // Mobile browser ki shart: awaz se pehle user ka aik tap chahiye.
    document.addEventListener('pointerdown', unlockSound);
    document.addEventListener('keydown', unlockSound);
    // App wapas samne aaye to notification subscription taza kar dein
    // aur awaz unlock rakhein (mobile par yehi masla hota hai).
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && getToken()) { unlockSound(); setupPush(false); }
    });
    var pushBtn = $('push-btn');
    if (pushBtn) pushBtn.addEventListener('click', async function () {
      if (isAndroidChrome()) { toast('Mobile par Mr Insurance app use karein — browser notification band hai.'); updatePushButton(); return; }
      try {
        if (!pushSupported()) { toast('Is browser mein notification nahi chalti. Dashboard ko Home Screen par add karke icon se kholein.'); updatePushButton(); return; }
        var perm = await Notification.requestPermission();
        if (perm !== 'granted') { toast('Notification Allow karein, warna dashboard band honay par bell nahi bajegi.'); updatePushButton(); return; }
        await subscribePush();
        toast('Notification ON ho gaya — dashboard band ho tab bhi bell bajegi.');
      } catch (e) {
        pushSetupDone = false; pushError = e.message || 'ON nahi hua.';
        toast('Notification ON nahi hua: ' + pushError);
        updatePushButton();
      }
    });
    var soundTestBtn = $('sound-test-btn');
    if (soundTestBtn) soundTestBtn.addEventListener('click', testSoundAndPush);
    // Composer: Enter = bhejein, Shift+Enter = nayi line (WhatsApp jaisa).
    document.addEventListener('keydown', function (ev) {
      if (ev.target && ev.target.id === 'wa-composer-text' && ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        sendWaComposer();
      }
    });
    document.addEventListener('paste', function (ev) {
      if (!ev.target || ev.target.id !== 'wa-composer-text') return;
      var files = (ev.clipboardData && ev.clipboardData.files) || [];
      for (var fi = 0; fi < files.length; fi++) {
        if (files[fi].type === 'image/png' || files[fi].type === 'image/jpeg') {
          ev.preventDefault();
          var imgErr2 = validateAttach(files[fi]);
          if (imgErr2) { toast(imgErr2); return; }
          state.inboxFile = files[fi];
          renderInbox();
          var ct3 = $('wa-composer-text');
          if (ct3) ct3.focus();
          toast('Tasveer lag gayi — bhejne ke liye send dabayein.');
          return;
        }
      }
    });
    document.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'inbox-search') {
        state.inboxSearch = ev.target.value;
        renderInbox();
        var si = $('inbox-search');
        if (si) { si.focus(); si.setSelectionRange(si.value.length, si.value.length); }
        return;
      }
      if (ev.target && ev.target.id === 'wa-composer-text') {
        state.inboxDraft = ev.target.value;
        autoGrowComposer();
        syncComposerButtons();
      }
    });
    // Aankh wala button — password box ke ANDAR, koi text nahi.
    // Login screen khulte hi password phir chhupa diya jata hai.
    $('toggle-password').addEventListener('click', function () {
      var pw = $('login-password');
      var show = pw.type === 'password';
      pw.type = show ? 'text' : 'password';
      this.closest('.password-field').classList.toggle('show', show);
      this.setAttribute('aria-label', show ? 'Password chhupayein' : 'Password dikhayein');
      pw.focus();
    });

    $('login-form').addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var code = $('login-password').value.trim(); // saved/copy password ke space khatam
      var err = $('login-error');
      try {
        var data = await apiLogin(code);
        localStorage.setItem(TOKEN_KEY, data.token);
        // Who logged in? Admin (Ali) or one SR — the role decides the view.
        state.me = { role: data.role || 'admin', srId: data.srId || null,
          srName: data.srName || OWNER_NAME, srPhone: data.srPhone || OWNER_PHONE };
        window.__miMe = state.me;
        // v34b: doosra banda login kare to pehle wale ki chat list saaf.
        try {
          if (localStorage.getItem('mi-cache-owner') !== cacheOwner()) cacheClearAll();
        } catch (e) {}
        err.hidden = true;
        showApp();
        await loadAll();
        setupPush(true);
      } catch (e) {
        err.textContent = /unauthorized|wrong password/i.test(e.message||'') ? 'Code ghalat hai — dobara sahi code likhein.' : (/failed to fetch|load failed|network/i.test(e.message||'') ? 'Network masla hai — internet check karke dobara Login dabayein.' : e.message);
        err.hidden = false;
      }
    });

    $('logout-btn').addEventListener('click', async function () {
      await removePush();
      try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
      cacheClearAll();
      showLogin();
      toast('Logout ho gaya.');
    });

    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { switchTab(t.dataset.tab); });
    });

    $('client-search').addEventListener('input', renderClients);
    $('client-sr-filter').addEventListener('change', renderClients);
    $('add-client-btn').addEventListener('click', function () { openClientForm(null); });
    $('client-modal-cancel').addEventListener('click', closeClientForm);
    $('client-modal').addEventListener('click', function (ev) { if (ev.target === $('client-modal')) closeClientForm(); });
    $('client-form').addEventListener('submit', saveClientForm);

    // Delegated clicks: client cards + SR team buttons (re-rendered content).
    document.addEventListener('click', async function (ev) {
      var btn = ev.target.closest('[data-act]');
      if (btn) {
        var id = parseInt(btn.dataset.id, 10);
        var act = btn.dataset.act;
        if (act === 'remind') doRemind(id);
        else if (act === 'paid') doPaid(id);
        else if (act === 'sr-alert') doSrAlert(id);
        else if (act === 'delete') doDelete(id);
        else if (act === 'edit') { var c = findClient(id); if (c) openClientForm(c); }
        return;
      }
      var voiceBtn = ev.target.closest('[data-wa-voice-play]');
      if (voiceBtn) { toggleWaVoice(voiceBtn); return; }
      var bulk = ev.target.closest('[data-sr-alert-all]');
      if (bulk) { doSrBulkAlert(parseInt(bulk.dataset.srAlertAll, 10)); return; }
      // Bubble ke chevron se Delete menu; menu ke bahir click par band.
      var msgMenuBtn = ev.target.closest('[data-wa-msg-menu]');
      if (msgMenuBtn) {
        var mid = parseInt(msgMenuBtn.dataset.waMsgMenu, 10);
        if (state.inboxMsgMenuId === mid) closeWaMsgMenu();
        else openWaMsgMenu(mid, msgMenuBtn.closest('.wa-bubble') || msgMenuBtn);
        return;
      }
      // Document par tap = download shuru, tasveer par tap = khule
      // (Ali, 25 Dec 2026). App mein native bridge, browser mein
      // blob download — dono isi raste se.
      var mediaAnchor = ev.target.closest('a[data-wa-media], a[data-wa-media-link]');
      if (mediaAnchor) {
        var bubbleEl = mediaAnchor.closest('[data-wa-bubble]');
        var tapMsg = bubbleEl ? findThreadMsg(parseInt(bubbleEl.dataset.waBubble, 10)) : null;
        if (tapMsg && tapMsg.mediaId) {
          ev.preventDefault();
          openOrDownloadWaMedia(tapMsg, !!mediaAnchor.dataset.waDocDownload);
          return;
        }
      }
      var locCard = ev.target.closest('a.wa-loc-card');
      if (locCard && window.MrInsuranceApp && window.MrInsuranceApp.openExternal) {
        ev.preventDefault();
        window.MrInsuranceApp.openExternal(locCard.href);
        return;
      }
      var fetchBtn = ev.target.closest('[data-wa-fetch-msg]');
      if (fetchBtn) {
        var fm = findThreadMsg(parseInt(fetchBtn.dataset.waFetchMsg, 10));
        if (fm) openOrDownloadWaMedia(fm, true);
        return;
      }
      var menuActionBtn = ev.target.closest('[data-wa-msg-action]');
      if (menuActionBtn) {
        var action = menuActionBtn.dataset.waMsgAction;
        var actMsg = findThreadMsg(state.inboxMsgMenuId);
        closeWaMsgMenu();
        if (!actMsg) return;
        if (action === 'delete') {
          try { await deleteWaMessages([actMsg.id]); }
          catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        } else if (action === 'open') {
          openOrDownloadWaMedia(actMsg, false);
        } else if (action === 'download') {
          openOrDownloadWaMedia(actMsg, true);
        } else if (action === 'copy') {
          var copyBody = String(actMsg.body || '')
            .replace(/\[(image|video|audio|document|sticker)\]/g, '').trim();
          copyWaText(copyBody || String(actMsg.body || ''));
        } else if (action === 'forward') {
          openWaForward(actMsg);
        } else if (action === 'copy-link') {
          var linkMatch = String(actMsg.body || '').match(/https?:\/\/\S+/);
          var coords = String(actMsg.body || '').match(/\((-?[\d.]+),\s*(-?[\d.]+)\)/);
          var link = linkMatch ? linkMatch[0]
            : coords ? 'https://www.google.com/maps/search/?api=1&query=' + coords[1] + ',' + coords[2]
            : String(actMsg.body || '');
          copyWaText(link, 'Link copy ho gaya.');
        }
        return;
      }
      var openMsgMenu = $('wa-msg-menu');
      if (openMsgMenu && !openMsgMenu.hidden && !ev.target.closest('#wa-msg-menu')) {
        closeWaMsgMenu();
      }
      if (ev.target.closest('#wa-send-btn')) { sendWaComposer(); return; }
      if (ev.target.closest('#wa-mic-btn')) { startWaRecording(); return; }
      if (ev.target.closest('#wa-record-cancel')) { finishWaRecording(false); toast('Voice cancel ho gaya.'); return; }
      if (ev.target.closest('#wa-record-send')) { finishWaRecording(true); return; }
      if (ev.target.closest('#wa-record-pause')) { toggleWaRecordPause(); return; }
      if (ev.target.closest('#wa-menu-file')) {
        var menu1 = $('wa-attach-menu');
        if (menu1) menu1.hidden = true;
        var fi = $('wa-file-input');
        if (fi) fi.click();
        return;
      }
      if (ev.target.closest('#wa-menu-location')) {
        var menu2 = $('wa-attach-menu');
        if (menu2) menu2.hidden = true;
        sendWaLocation();
        return;
      }
      if (ev.target.closest('#wa-sticker-btn')) {
        var panel = $('wa-sticker-panel');
        if (panel) {
          if (panel.hidden) {
            var saved = waSavedStickers();
            panel.innerHTML = saved.length
              ? saved.map(function (x) {
                  return '<img class="wa-sticker-pick" data-wa-sticker-pick="' + esc(x.id) + '" src="' + x.data + '" alt="Sticker">';
                }).join('')
              : '<div class="wa-sticker-empty">Abhi koi sticker save nahi. Client sticker bhejega to khud save ho jayega.</div>';
          }
          panel.hidden = !panel.hidden;
        }
        return;
      }
      var stickerPick = ev.target.closest('[data-wa-sticker-pick]');
      if (stickerPick) {
        var pick = waSavedStickers().filter(function (x) {
          return x.id === stickerPick.dataset.waStickerPick;
        })[0];
        if (pick) {
          // Sticker webp hota hai, API image JPG/PNG leti hai — PNG
          // bana kar file laga dein, phir Send dabane se jayega.
          var simg = new Image();
          simg.onload = function () {
            var cv = document.createElement('canvas');
            cv.width = simg.naturalWidth || 512;
            cv.height = simg.naturalHeight || 512;
            cv.getContext('2d').drawImage(simg, 0, 0);
            cv.toBlob(function (blob) {
              if (!blob) { toast('Sticker tayyar nahi hua.'); return; }
              state.inboxFile = new File([blob], 'sticker.png', { type: 'image/png' });
              renderInbox();
              toast('Sticker lag gaya — Send dabayein.');
            }, 'image/png');
          };
          simg.onerror = function () { toast('Sticker tayyar nahi hua.'); };
          simg.src = pick.data;
        }
        return;
      }
      if (ev.target.closest('#wa-attach-btn')) {
        var menu = $('wa-attach-menu');
        if (menu) menu.hidden = !menu.hidden;
        return;
      }
      // Attach menu ke bahir click ho to menu band ho jaye.
      var openMenu = $('wa-attach-menu');
      if (openMenu && !openMenu.hidden && !ev.target.closest('.wa-attach-wrap')) {
        openMenu.hidden = true;
      }
      if (ev.target.closest('#wa-file-remove')) {
        state.inboxFile = null;
        renderInbox();
        return;
      }
      if (ev.target.closest('#inbox-select-toggle')) {
        state.inboxSelectMode = !state.inboxSelectMode;
        renderInbox();
        return;
      }
      var waReply = ev.target.closest('[data-wa-reply]');
      if (waReply) {
        var to = waReply.dataset.waReply;
        var row = waReply.closest('.sr-phone-row');
        var inp = row ? row.querySelector('[data-wa-reply-text]') : document.querySelector('[data-wa-reply-text="' + to + '"]');
        var text = inp ? inp.value.trim() : '';
        if (!text) { toast('Pehle jawab likhein.'); return; }
        try {
          await api('/api/wa-reply', { method: 'POST', tries: 3, timeoutMs: 20000, body: { to: to, text: text, clientMsgId: temp.clientMsgId } });
          toast('Jawab bhej diya.');
          await loadInbox();
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      if (ev.target.id === 'inbox-select-all') {
        document.querySelectorAll('.inbox-check').forEach(function (c) { c.checked = ev.target.checked; });
        return;
      }
      var delSel = ev.target.closest('#inbox-delete-selected');
      var delOne = ev.target.closest('[data-inbox-delete]');
      if (delSel || delOne) {
        var ids = delOne ? [parseInt(delOne.dataset.inboxDelete, 10)]
          : Array.from(document.querySelectorAll('.inbox-check:checked')).map(function (c) { return parseInt(c.value, 10); });
        try {
          if (await deleteWaMessages(ids)) { state.inboxSelectMode = false; renderInbox(); }
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      var ho = ev.target.closest('[data-hist-open]');
      if (ho) { state.histOpen = state.histOpen === ho.dataset.histOpen ? null : ho.dataset.histOpen; renderHistory(); return; }
      var hd = ev.target.closest('[data-hist-del]');
      if (hd && confirm('Is client ki history delete kar dun?')) {
        try {
          var delRes = await api('/api/history/delete', { method: 'POST', body: { key: hd.dataset.histDel } });
          state.histOpen = null;
          // History tab dobara load karein — loadAll() history refresh nahi
          // karta tha, is liye delete ke baad bhi box screen par rehta tha.
          await loadHistory();
          toast(delRes && delRes.deleted ? 'History delete ho gayi.' : 'Ye history pehle hi delete ho chuki thi.');
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      if (ev.target.id === 'year-back') { state.yearFilter = null; renderClients(); document.querySelector('[data-tab="aaj"]') && document.querySelector('[data-tab="aaj"]').click(); return; }
      var yb = ev.target.closest('[data-year]');
      if (yb) { state.yearFilter = yb.dataset.year; document.querySelector('[data-tab="clients"]') && document.querySelector('[data-tab="clients"]').click(); renderClients(); return; }
      if (ev.target.closest('#inbox-copy-number') || ev.target.closest('#inbox-client-number')) {
        // Number ko press karein ya button dabayein — copy ho jata hai
        // (Ali, 25 Dec 2026). 92 wala number 0 se shuru karke copy
        // hota hai taake dialer mein seedha paste ho jaye.
        copyClientNumber();
        return;
      }
      if (ev.target.closest('#inbox-load-older')) { loadOlderThread(); return; }
      if (ev.target.closest('#inbox-search-toggle')) {
        state.inboxSearchOpen = !state.inboxSearchOpen;
        if (!state.inboxSearchOpen) state.inboxSearch = '';
        renderInbox();
        var sIn = $('inbox-search');
        if (sIn) sIn.focus();
        return;
      }
      if (ev.target.closest('#inbox-search-close')) {
        state.inboxSearchOpen = false;
        state.inboxSearch = '';
        renderInbox();
        return;
      }
      var filterTab = ev.target.closest('[data-inbox-filter]');
      if (filterTab) {
        state.inboxFilter = filterTab.dataset.inboxFilter;
        if (state.inboxFilter === 'srassigned') {
          state.srAssignedSrId = null;
          renderInbox();
          loadSrAssignments();
        } else renderInbox();
        return;
      }
      var srAssignedRow = ev.target.closest('[data-sr-assigned-sr]');
      if (srAssignedRow) {
        state.srAssignedSrId = parseInt(srAssignedRow.dataset.srAssignedSr, 10) || null;
        renderInbox();
        return;
      }
      if (ev.target.closest('[data-sr-assigned-back]')) {
        state.srAssignedSrId = null;
        renderInbox();
        return;
      }
      if (ev.target.closest('#inbox-block-toggle')) {
        var metaB = state.threadMeta || {};
        var willBlock = !metaB.blocked;
        var sawalB = willBlock
          ? 'Is client ko block kar dun? Is ke message par auto-reply nahi jayega aur aap bhi message nahi bhej sakenge.'
          : 'Is client ko unblock kar dun? Auto-reply aur message dobara chal jayenge.';
        if (!confirm(sawalB)) return;
        try {
          var blkRes = await api('/api/wa-block', { method: 'POST',
            body: { waId: state.openThread, blocked: willBlock } });
          toast(willBlock
            ? (blkRes.metaBlocked
                ? 'Client block ho gaya — WhatsApp par bhi block lag gaya hai.'
                : 'Client dashboard mein block ho gaya — auto-reply band hai. (WhatsApp ka asal block nahi laga.)')
            : 'Client unblock ho gaya.');
          await loadInbox();
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      if (ev.target.closest('#inbox-chat-delete')) {
        if (!confirm('Poori chat dashboard se delete kar dun? Client ke WhatsApp se kuch delete nahi hoga. Client dobara message kare to chat wapas aa jayegi.')) return;
        try {
          await api('/api/wa-conversation/delete', { method: 'POST', body: { waId: state.openThread } });
          state.openThread = null;
          state.threadMessages = [];
          state.threadMeta = null;
          toast('Chat delete ho gayi.');
          await loadInbox();
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      if (ev.target.closest('#inbox-back')) {
        state.openThread = null;
        state.inboxSelectMode = false;
        state.inboxDraft = '';
        state.inboxFile = null;
        state.threadMessages = [];
        state.threadMeta = null;
        state.threadHasMore = false;
        renderInbox();
        return;
      }
      var thread = ev.target.closest('[data-thread]');
      if (thread) {
        state.openThread = thread.dataset.thread;
        state.inboxSelectMode = false;
        state.inboxDraft = '';
        state.inboxFile = null;
        var cachedThread = state.threadCache[state.openThread] || threadCacheLoad(state.openThread);
        state.threadMessages = cachedThread ? cachedThread.messages : [];
        state.threadHasMore = cachedThread ? cachedThread.hasMore : false;
        state.threadMeta = cachedThread ? cachedThread.meta : null;
        state.conversations.forEach(function (c) {
          if (c.waId === state.openThread) { state.threadMeta = c; c.unreadCount = 0; }
        });
        state.inboxScrollBottom = true;
        threadLoadFailedWaId = '';
        renderInbox();
        (function tryLoad(n) {
          var waId = state.openThread;
          loadThread(waId).catch(function (e) {
            if (e.message === 'unauthorized' || state.openThread !== waId) return;
            // Network hichki: peeche khud dobara koshish, toast sirf
            // tab jab screen par kuch bhi na ho aur koshishein khatam.
            if (n < 5) {
              threadLoadFailedWaId = waId;
              renderInbox();
              setTimeout(function () {
                if (state.openThread === waId) tryLoad(n + 1);
              }, [3000, 6000, 10000, 15000][n - 1] || 15000);
            } else if (!state.threadMessages.length) toast(e.message);
          });
        })(1);
        return;
      }
      var release = ev.target.closest('[data-lead-release]');
      if (release) {
        var waId = release.dataset.leadRelease;
        try {
          await api('/api/lead-assignments/' + encodeURIComponent(waId) + '/release', { method: 'POST' });
          toast('Assign hata diya — lead wapas admin ke paas hai.');
          await loadInbox();
          if (state.inboxFilter === 'srassigned') loadSrAssignments();
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      var assign = ev.target.closest('[data-lead-assign]');
      if (assign) {
        var waId2 = assign.dataset.leadAssign;
        var row = assign.closest('.sr-phone-row');
        var sel = row ? row.querySelector('select') : null;
        var srId = sel ? parseInt(sel.value, 10) : 0;
        if (!srId) { toast('Pehle SR chunein.'); return; }
        try {
          var asgRes = await api('/api/lead-assignments/' + encodeURIComponent(waId2) + '/assign', { method: 'POST', body: { srId: srId } });
          var asgMsg = 'Lead assign kar diya.';
          if (asgRes.alert) asgMsg += asgRes.alert.sent ? ' SR ko WhatsApp alert bhej diya.' : ' (Alert nahi gaya: ' + (asgRes.alert.reason || 'number nahi hai') + '.)';
          toast(asgMsg);
          await loadInbox();
          if (state.inboxFilter === 'srassigned') loadSrAssignments();
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      var saveWa = ev.target.closest('[data-sr-save-wa]');
      if (saveWa) {
        var srId2 = parseInt(saveWa.dataset.srSaveWa, 10);
        var input2 = document.querySelector('[data-sr-wa="' + srId2 + '"]');
        var waNum = input2 ? input2.value.trim() : '';
        try {
          await api('/api/srs/' + srId2, { method: 'PUT', body: { waNumber: waNum } });
          toast(waNum ? 'Alert number save ho gaya.' : 'Alert number hata diya — is SR ko alert nahi jayega.');
          await loadAll();
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      var setCode = ev.target.closest('[data-sr-set-code]');
      if (setCode) {
        var srId3 = parseInt(setCode.dataset.srSetCode, 10);
        var codeInput = document.querySelector('[data-sr-code="' + srId3 + '"]');
        var newCode = codeInput ? codeInput.value.trim() : '';
        if (newCode.length < 4) { toast('Code kam az kam 4 haroof/number ka likhein.'); return; }
        try {
          var setRes = await api('/api/sr-code-set', { method: 'POST', body: { srId: srId3, code: newCode } });
          if (codeInput) codeInput.value = '';
          toast((setRes.srName || 'SR') + ' ka login code set ho gaya — ab isi code se login hoga.');
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
        return;
      }
      var save = ev.target.closest('[data-sr-save-phone]');
      if (save) {
        var srId = parseInt(save.dataset.srSavePhone, 10);
        var input = document.querySelector('[data-sr-phone="' + srId + '"]');
        var phone = input ? input.value.trim() : '';
        try {
          await api('/api/srs/' + srId, { method: 'PUT', body: { phone: phone } });
          toast('SR ka number save ho gaya.');
          await loadAll();
        } catch (e) { if (e.message !== 'unauthorized') toast(e.message); }
      }
    });

    // Mobile par bubble ko dair tak dabayein (long-press) to Delete menu
    // khul jaye, WhatsApp jaisa. Computer par right-click se bhi khulta hai.
    var waPressTimer = null, waPressFired = false, waPressX = 0, waPressY = 0;
    function cancelWaPress() {
      if (waPressTimer) { clearTimeout(waPressTimer); waPressTimer = null; }
      document.querySelectorAll('.wa-bubble-pressed').forEach(function (el) {
        el.classList.remove('wa-bubble-pressed');
      });
    }
    document.addEventListener('pointerdown', function (ev) {
      if (!ev.target.closest) return;
      // Number ko dair tak dabayein to copy (tap par bhi copy hota hai).
      if (ev.target.closest('#inbox-client-number')) {
        waPressFired = false;
        waPressX = ev.clientX; waPressY = ev.clientY;
        cancelWaPress();
        waPressTimer = setTimeout(function () {
          waPressTimer = null;
          waPressFired = true;
          if (navigator.vibrate) navigator.vibrate(30);
          copyClientNumber();
        }, 450);
        return;
      }
      var bubble = ev.target.closest('[data-wa-bubble]');
      if (!bubble || ev.target.closest('[data-wa-msg-menu]')) return;
      waPressFired = false;
      waPressX = ev.clientX; waPressY = ev.clientY;
      cancelWaPress();
      waPressTimer = setTimeout(function () {
        waPressTimer = null;
        waPressFired = true;
        bubble.classList.add('wa-bubble-pressed');
        if (navigator.vibrate) navigator.vibrate(30);
        openWaMsgMenu(parseInt(bubble.dataset.waBubble, 10), bubble);
      }, 450);
    });
    document.addEventListener('pointerup', cancelWaPress);
    document.addEventListener('pointercancel', cancelWaPress);
    document.addEventListener('pointermove', function (ev) {
      if (Math.abs(ev.clientX - waPressX) > 10 || Math.abs(ev.clientY - waPressY) > 10) cancelWaPress();
    });
    document.addEventListener('click', function (ev) {
      // Long-press ke baad wala click (masalan location card ka link)
      // na chale — menu khula hai, pehle wohi band/delete ho.
      if (waPressFired) { waPressFired = false; ev.preventDefault(); ev.stopPropagation(); }
    }, true);
    document.addEventListener('contextmenu', function (ev) {
      if (!ev.target.closest) return;
      if (ev.target.closest('#inbox-client-number')) {
        ev.preventDefault();
        copyClientNumber();
        return;
      }
      var bubble = ev.target.closest('[data-wa-bubble]');
      if (!bubble) return;
      ev.preventDefault();
      openWaMsgMenu(parseInt(bubble.dataset.waBubble, 10), bubble);
    });

    // Auto-lead toggle (SR Team tab): admin chooses which SRs get
    // auto-assigned interested leads. Change fires for checkboxes.
    document.addEventListener('change', async function (ev) {
      if (ev.target.id === 'wa-file-input') {
        var f = ev.target.files && ev.target.files[0];
        ev.target.value = '';
        if (!f) return;
        var ferr = validateAttach(f);
        if (ferr) { toast(ferr); return; }
        state.inboxFile = f;
        renderInbox();
        var ct = $('wa-composer-text');
        if (ct) ct.focus();
        return;
      }
      var t = ev.target.closest ? ev.target.closest('[data-lead-auto]') : null;
      if (!t) return;
      var srId = parseInt(t.dataset.leadAuto, 10);
      var on = !!t.checked;
      try {
        await api('/api/lead-settings', { method: 'POST', body: { srId: srId, enabled: on } });
        toast(on ? 'Auto lead ON — interested leads is SR ko bhi milenge.' : 'Auto lead OFF — is SR ko auto lead nahi milega.');
        await loadAll();
      } catch (e) {
        if (e.message !== 'unauthorized') toast(e.message);
        t.checked = !on;
      }
    });
  }


  // ---------- App install (Ali, 24 Dec 2026) ----------
  // Mobile Android: APK download (website par host). Desktop Chrome/Edge:
  // PWA install prompt. App ke andar / pehle se installed ho to button chhupa.
  var deferredInstall = null;
  function isAndroid() { return /Android/i.test(navigator.userAgent); }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    // Android par browser wala PWA install NAHI — seedha asli app
    // (APK) download hogi (Ali, 25 Dec 2026: "website se download
    // par browser wala download ho raha hai, app hi download ho").
    // PWA prompt sirf desktop ke liye rakha hai.
    if (!isAndroid()) deferredInstall = e;
  });
  // Latest app version — nayi APK aaye to yahan badlein. App ke andar
  // version nazar aata hai; purani app ho to "App update karein"
  // button dikhta hai (Ali, 24 Dec 2026: update hua ya nahi, confusion).
  var LATEST_APP_VERSION = '4.0';
  function compareAppVersion(a, b) {
    var pa = String(a || '0').split('.'), pb = String(b || '0').split('.');
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var d = (parseInt(pa[i], 10) || 0) - (parseInt(pb[i], 10) || 0);
      if (d) return d;
    }
    return 0;
  }
  function appVersion() {
    try {
      if (window.MrInsuranceApp && window.MrInsuranceApp.getVersion) {
        return String(window.MrInsuranceApp.getVersion());
      }
    } catch (e) {}
    return null; // app nahi, ya purani app (version wala bridge nahi)
  }
  function appAlreadyInstalled() {
    return !!window.MrInsuranceApp ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }
  function updateInstallButtons() {
    var inApp = !!window.MrInsuranceApp;
    var ver = appVersion();
    var outdated = inApp && (!ver || compareAppVersion(ver, LATEST_APP_VERSION) < 0);
    ['install-btn', 'install-btn-login'].forEach(function (id) {
      var b = $(id); if (!b) return;
      if (outdated) {
        b.hidden = false;
        b.textContent = 'App update karein (nayi v' + LATEST_APP_VERSION + ')';
      } else {
        b.hidden = appAlreadyInstalled();
        b.textContent = isAndroid() ? 'Mobile app download karein' : 'PC par app install karein';
      }
    });
    ['app-version', 'app-version-login'].forEach(function (id) {
      var el = $(id); if (!el) return;
      el.hidden = false;
      if (inApp) {
        el.textContent = outdated
          ? 'App purani hai' + (ver ? ' (v' + ver + ')' : '') + ' — update karein, awaz theek ho jayegi'
          : 'App v' + ver + ' — latest hai ✓';
      } else if (/Android/i.test(navigator.userAgent)) {
        el.textContent = 'Ye browser hai — oopar wala button dabakar Mr Insurance app download karein (nayi v' + LATEST_APP_VERSION + ')';
      } else {
        el.textContent = 'PC par app install karke desktop se seedha kholein. Mobile app nayi v' + LATEST_APP_VERSION + ' hai.';
      }
    });
  }
  async function installApp() {
    // App ke andar purani version: nayi APK download karwao.
    if (window.MrInsuranceApp && (!appVersion() || compareAppVersion(appVersion(), LATEST_APP_VERSION) < 0)) {
      if (window.MrInsuranceApp.openUpdate) { window.MrInsuranceApp.openUpdate(); }
      else { window.location.href = 'Mr-Insurance-Dashboard.apk'; }
      toast('Nayi app download ho rahi hai — download ke baad file par tap karke Install/Update karein.');
      return;
    }
    // Android: hamesha seedha asli app (APK) download — browser wala
    // PWA install kabhi nahi (Ali, 25 Dec 2026). Har SR ke liye asani:
    // dashboard kholo, button dabao, app download.
    if (isAndroid()) {
      window.location.href = 'Mr-Insurance-Dashboard.apk';
      toast('App download ho rahi hai — download ke baad file par tap karke Install karein. "Install unknown apps" aaye to Allow kar dein.');
      return;
    }
    if (deferredInstall) {
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (e) {}
      deferredInstall = null; updateInstallButtons(); return;
    }
    toast('Desktop par install: Chrome/Edge ke address bar mein install wala icon dabayein, ya menu (⋮) > "Mr Insurance install karein" chunein. Phir app desktop se seedha khulegi.');
  }
  ['install-btn', 'install-btn-login'].forEach(function (id) {
    var b = $(id); if (b) b.addEventListener('click', installApp);
  });
  updateInstallButtons();

  // ---------- boot ----------------------------------------------------------

  bindEvents();
  tryResumeSession();

  // Expose pure helpers for Node unit tests (harmless in the browser).
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { normalizeWaNumber: normalizeWaNumber, waLink: waLink, fmtRs: fmtRs,
      fmtDate: fmtDate, daysBetween: daysBetween, bucketFor: bucketFor, freqLabel: freqLabel,
      reminderMessage: reminderMessage, srAlertMessage: srAlertMessage, srBulkAlertMessage: srBulkAlertMessage,
      checkNewIncoming: checkNewIncoming, resetInboxSoundState: resetInboxSoundState,
      waMediaLabel: waMediaLabel, waPreview: waPreview, waBubbleBody: waBubbleBody,
      waSortAsc: waSortAsc, waveLevel: waveLevel, fmtRecordTime: fmtRecordTime };
  }
})();
