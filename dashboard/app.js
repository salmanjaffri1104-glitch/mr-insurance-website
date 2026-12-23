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

  var API_BASE = (window.APP_CONFIG && window.APP_CONFIG.API_BASE) || '';
  var OWNER_NAME = 'Ali Salman';
  var OWNER_PHONE = '0336-3598210'; // shown in every message so clients call back here
  var TOKEN_KEY = 'mi-dashboard-token';

  var state = { me: null, srs: [], clients: [], history: [], messages: [], dashboard: null, tab: 'aaj' };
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

  function unlockSound() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!soundCtx) soundCtx = new AC();
      if (soundCtx.state === 'suspended') soundCtx.resume();
    } catch (e) { /* awaz na mile to dashboard phir bhi chale */ }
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

  function resetInboxSoundState() {
    inboxBaselineDone = false;
    knownWaIds = {};
    maxSeenIncomingId = 0;
  }

  // Returns true jab waqai naya incoming message aya ho.
  function checkNewIncoming(messages) {
    var fresh = [];
    var isNewClient = false;
    (messages || []).forEach(function (m) {
      if (m.direction === 'in' && Number(m.id) > maxSeenIncomingId && inboxBaselineDone) {
        fresh.push(m);
        if (!knownWaIds[m.waId]) isNewClient = true;
      }
    });
    (messages || []).forEach(function (m) {
      if (m.waId) knownWaIds[m.waId] = true;
      if (m.direction === 'in' && Number(m.id) > maxSeenIncomingId) maxSeenIncomingId = Number(m.id);
    });
    if (!inboxBaselineDone) { inboxBaselineDone = true; return false; }
    if (!fresh.length) return false;
    beepLoud(isNewClient ? 3 : 1);
    try {
      if (window.speechSynthesis) {
        for (var vi = 0; vi < 2; vi++) {
          var u = new SpeechSynthesisUtterance(isNewClient ? 'New client message' : 'Old client message');
          u.volume = 1; u.rate = 0.9; u.pitch = 1.1;
          window.speechSynthesis.speak(u);
        }
      }
    } catch (e) {}
    toast(isNewClient ? 'Naya client! Inbox mein naya message aya hai.' : 'Inbox mein naya message aya hai.');
    try {
      if (window.Notification && Notification.permission === 'granted') {
        new Notification(isNewClient ? 'New client message' : 'Old client message', { body: 'Dashboard Inbox mein naya message aya hai.' });
      }
    } catch (e) {}
    return true;
  }

  function userBusyInInbox() {
    // Jawab likhte / file lagaye / select karte waqt screen dobara na
    // banayein — likha hua aur focus mehfooz rahe. Awaz phir bhi bajegi.
    var ae = document.activeElement;
    if (ae && ae.id === 'wa-composer-text') return true;
    if (state.inboxFile) return true;
    var playing = document.querySelectorAll('video, audio');
    for (var pi = 0; pi < playing.length; pi++) if (!playing[pi].paused) return true;
    if (state.inboxSelectMode && document.querySelector('.inbox-check:checked')) return true;
    return false;
  }

  async function pollInbox() {
    if (inboxPollBusy || !getToken()) return;
    inboxPollBusy = true;
    try {
      var d = await api('/api/wa-messages');
      var msgs = d.messages || [];
      var hadNew = checkNewIncoming(msgs);
      state.messages = msgs;
      // Jawab likhte / select karte waqt screen dobara na banayein,
      // warna likha hua jawab ur jayega. Awaz phir bhi bajegi.
      if (hadNew && state.tab === 'inbox' && !userBusyInInbox()) renderInbox();
    } catch (e) { /* network hichki par khamoshi — agla check 15s baad */ }
    inboxPollBusy = false;
  }

  function startInboxPolling() {
    if (inboxPollTimer) return;
    pollInbox();
    inboxPollTimer = setInterval(pollInbox, 15000);
  }

  // ---------- API -----------------------------------------------------------

  function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }

  async function api(path, options) {
    options = options || {};
    var headers = { 'Content-Type': 'application/json' };
    var token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    var res = await fetch(API_BASE + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    if (res.status === 401) { showLogin('Session khatam ho gaya — dobara login karein.'); throw new Error('unauthorized'); }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
    return data;
  }

  async function apiLogin(code) {
    var res = await fetch(API_BASE + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code }),
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || ('Login failed (' + res.status + ')'));
    return data;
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
  function updatePushButton() {
    var btn = $('push-btn');
    if (!btn) return;
    btn.hidden = !(pushSupported() && Notification.permission !== 'granted');
  }
  async function subscribePush() {
    var reg = await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    var sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }
    await api('/api/push-subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
    updatePushButton();
    return true;
  }
  // Login ke baad: permission mili hui ho to khud subscribe; pehli dafa
  // login par permission mangi jati hai; session resume par sirf button
  // dikhta hai taake bina tap ke popup na aaye.
  async function setupPush(askPermission) {
    if (!pushSupported() || !getToken()) { updatePushButton(); return; }
    try {
      if (Notification.permission === 'default' && askPermission) {
        await Notification.requestPermission();
      }
      if (Notification.permission === 'granted' && !pushSetupDone) {
        pushSetupDone = true;
        await subscribePush();
      }
    } catch (e) { pushSetupDone = false; }
    updatePushButton();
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
  }

  function showApp() {
    $('login-screen').hidden = true;
    // Inline hide: works even if the browser still holds an old styles.css
    // in cache (its display:flex used to override the [hidden] attribute).
    $('login-screen').style.display = 'none';
    $('app').hidden = false;
    window.scrollTo(0, 0);
  }

  async function tryResumeSession() {
    if (!API_BASE || API_BASE.indexOf('REPLACE-WITH') !== -1) {
      showLogin('API abhi set nahi hai — config.js mein Worker URL daalein (deploy guide dekhein).');
      return;
    }
    if (!getToken()) { showLogin(); return; }
    try {
      await loadAll();
      showApp();
      setupPush(false);
    } catch (e) {
      if (e.message !== 'unauthorized') toast(e.message);
    }
  }

  // ---------- data loading --------------------------------------------------

  async function loadAll() {
    var dash = await api('/api/dashboard');
    state.dashboard = dash;
    state.me = dash.me || null;
    state.srs = dash.srs;
    var cl = await api('/api/clients');
    state.clients = cl.clients;
    fillSrSelects();
    applyRoleUI();
    render();
    startInboxPolling();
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
    } else {
      roleEl.textContent = 'Admin — Ali Salman (sab SRs, sab clients)';
    }
  }

  async function loadHistory() {
    var h = await api('/api/history?limit=200');
    state.history = h.history;
    renderHistory();
  }

  async function loadInbox() {
    var d = await api('/api/wa-messages');
    state.messages = d.messages || [];
    checkNewIncoming(state.messages);
    renderInbox();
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

  function waDayLabel(iso) {
    var key = waDayKey(iso), today = todayLocal();
    if (key === today) return 'Aaj';
    var y = new Date(); y.setDate(y.getDate() - 1);
    var yKey = y.getFullYear() + '-' + String(y.getMonth() + 1).padStart(2, '0') + '-' + String(y.getDate()).padStart(2, '0');
    if (key === yKey) return 'Kal';
    return fmtDate(key);
  }

  function waListTime(iso) {
    if (!iso) return '';
    var label = waDayLabel(iso);
    return label === 'Aaj' ? waClock(iso) : label;
  }

  function waInitials(name) {
    var parts = String(name || '?').trim().split(/\s+/);
    var s = (parts[0] || '?').charAt(0);
    if (parts.length > 1) s += parts[parts.length - 1].charAt(0);
    return s.toUpperCase();
  }

  var WA_AVATAR_COLORS = ['#008069', '#0b2a5b', '#7c4dff', '#c2185b', '#e65100', '#00695c', '#455a64', '#6a1b9a'];
  function waAvatar(name, waId) {
    var seed = String(waId || name || '');
    var n = 0;
    for (var i = 0; i < seed.length; i++) n += seed.charCodeAt(i);
    return '<span class="wa-avatar" style="background:' + WA_AVATAR_COLORS[n % WA_AVATAR_COLORS.length] + '">' +
      esc(waInitials(name)) + '</span>';
  }

  // Media message ki saaf pehchan: [image] jaisi placeholder ya file naam.
  function waMediaLabel(m) {
    var map = { image: '📷 Tasveer', document: '📄 Document', audio: '🎤 Voice message',
      video: '🎥 Video', sticker: '🏷️ Sticker', location: '📍 Location', contacts: '👤 Contact' };
    if (map[m.type]) return map[m.type];
    var ph = /^\[(\w+)\]$/.exec(String(m.body || '').trim());
    if (ph && map[ph[1]]) return map[ph[1]];
    return '';
  }

  function waPreview(m) {
    var text;
    if (m.type === 'reaction' || m.type === 'location' || m.type === 'contacts') {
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
  var waMediaLoading = {};

  function applyWaMedia(id, url) {
    document.querySelectorAll('[data-wa-media="' + id + '"]').forEach(function (el) {
      if (el.tagName === 'A') el.href = url; else el.src = url;
    });
    document.querySelectorAll('[data-wa-media-link="' + id + '"]').forEach(function (el) {
      el.href = url;
    });
  }

  function hydrateWaMedia() {
    var ids = {};
    document.querySelectorAll('[data-wa-media]').forEach(function (el) {
      ids[el.getAttribute('data-wa-media')] = true;
    });
    Object.keys(ids).forEach(function (id) {
      if (waMediaUrls[id]) { applyWaMedia(id, waMediaUrls[id]); return; }
      if (waMediaLoading[id]) return;
      waMediaLoading[id] = true;
      var headers = {};
      var token = getToken();
      if (token) headers['Authorization'] = 'Bearer ' + token;
      fetch(API_BASE + '/api/wa-media/' + encodeURIComponent(id), { headers: headers })
        .then(function (res) {
          if (res.status === 401) { showLogin('Session khatam ho gaya — dobara login karein.'); throw new Error('unauthorized'); }
          if (!res.ok) throw new Error('media ' + res.status);
          return res.blob();
        })
        .then(function (blob) {
          waMediaUrls[id] = URL.createObjectURL(blob);
          applyWaMedia(id, waMediaUrls[id]);
        })
        .catch(function () {
          document.querySelectorAll('[data-wa-media="' + id + '"]').forEach(function (el) {
            var note = document.createElement('div');
            note.className = 'wa-media-note';
            note.textContent = 'Media load nahi hua.';
            if (el.parentNode) el.parentNode.replaceChild(note, el);
          });
        })
        .then(function () { delete waMediaLoading[id]; });
    });
  }

  function waBubbleBody(m) {
    var body = String(m.body || '');
    var html = '';
    if (m.type === 'auto') html += '<div class="wa-auto-tag">Auto jawab</div>';

    if (m.type === 'reaction') {
      var emoji = body.replace(/^Reaction:\s*/, '');
      html += '<div class="wa-reaction">' + esc(emoji || 'Reaction') + '</div>';
      return html;
    }
    if (m.type === 'location') {
      html += '<div class="wa-text">' + esc(body).replace(/\n/g, '<br>') + '</div>';
      var coords = /\((-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\)/.exec(body);
      if (coords) {
        html += '<a class="wa-map-link" target="_blank" rel="noopener" href="https://www.google.com/maps?q=' +
          encodeURIComponent(coords[1] + ',' + coords[2]) + '">Map par kholein</a>';
      }
      return html;
    }
    if (m.type === 'contacts') {
      html += '<div class="wa-text">' + esc(body).replace(/\n/g, '<br>') + '</div>';
      return html;
    }

    var media = waMediaLabel(m);
    if (media) {
      var cached = m.mediaId && waMediaUrls[m.mediaId] ? waMediaUrls[m.mediaId] : '';
      if (m.mediaId && m.type === 'sticker') {
        html += '<img class="wa-sticker" data-wa-media="' + m.mediaId + '" alt="Sticker"' +
          (cached ? ' src="' + cached + '"' : '') + '>';
      } else if (m.mediaId && m.type === 'image') {
        html += '<a data-wa-media-link="' + m.mediaId + '" target="_blank" rel="noopener"' +
          (cached ? ' href="' + cached + '"' : '') + '>' +
          '<img class="wa-img" data-wa-media="' + m.mediaId + '" alt="Tasveer"' +
          (cached ? ' src="' + cached + '"' : '') + '></a>';
      } else if (m.mediaId && m.type === 'video') {
        html += '<video class="wa-video" data-wa-media="' + m.mediaId + '" controls playsinline preload="metadata"' +
          (cached ? ' src="' + cached + '"' : '') + '></video>';
      } else if (m.mediaId && m.type === 'audio') {
        html += '<div class="wa-media">🎤 Voice message</div>' +
          '<audio class="wa-audio" data-wa-media="' + m.mediaId + '" controls preload="metadata"' +
          (cached ? ' src="' + cached + '"' : '') + '></audio>';
      } else if (m.mediaId && m.type === 'document') {
        var fname = m.mediaName || body || 'Document';
        html += '<a class="wa-doc" data-wa-media="' + m.mediaId + '" download="' + esc(fname) + '"' +
          (cached ? ' href="' + cached + '"' : '') + '>📄 ' + esc(fname) +
          '<span>Download karein</span></a>';
      } else {
        html += '<div class="wa-media">' + esc(media) + '</div>';
        if (m.direction === 'in') {
          html += '<div class="wa-media-note">Purana media hai — file us waqt save nahi hui thi.</div>';
        }
      }
      var caption = body.replace(/\[(image|video|audio|document|sticker)\]/g, '').trim();
      if (caption && !(m.type === 'document' && caption === (m.mediaName || ''))) {
        html += '<div class="wa-text">' + esc(caption).replace(/\n/g, '<br>') + '</div>';
      }
    } else {
      html += '<div class="wa-text">' + esc(body).replace(/\n/g, '<br>') + '</div>';
    }
    return html;
  }

  function threadMeta(msgs) {
    // Assignment/client maloomat har message par wohi hoti hai — taaza wala lo.
    return msgs.length ? msgs[msgs.length - 1] : {};
  }

  function renderInbox() {
    var el = $('list-inbox');
    if (!state.messages.length && !state.openThread) {
      el.innerHTML = '<p class="empty">Abhi koi message nahi aya.</p>';
      return;
    }
    // Draft mehfooz rakhein taake poll par dobara render se likha na ure.
    var ta = $('wa-composer-text');
    if (ta) state.inboxDraft = ta.value;
    var box = $('wa-messages');
    var nearBottom = !box || (box.scrollHeight - box.scrollTop - box.clientHeight < 120);

    if (!state.openThread) {
      var threads = {}, order = [];
      state.messages.forEach(function (m) {
        if (!threads[m.waId]) { threads[m.waId] = []; order.push(m.waId); }
        threads[m.waId].push(m);
      });
      el.innerHTML = '<div class="wa-list">' + order.map(function (waId) {
        var list = threads[waId], last = list[0]; // messages taaza pehle aate hain
        var name = last.clientName || last.name || waId;
        var sub = '';
        if (!isSr()) {
          if (last.assignedSrName) sub = 'Lead → ' + last.assignedSrName;
          else if (last.srName) sub = 'SR: ' + last.srName;
          else sub = 'Naya number';
          if (last.interested) sub += ' • Interested';
        }
        return '<div class="wa-contact" data-thread="' + esc(waId) + '">' + waAvatar(name, waId) +
          '<div class="wa-contact-main"><div class="wa-contact-top"><b>' + esc(name) + '</b>' +
          '<time>' + esc(waListTime(last.createdAt)) + '</time></div>' +
          '<div class="wa-contact-preview">' + esc(waPreview(last)) + '</div>' +
          (sub ? '<div class="wa-contact-sub">' + esc(sub) + '</div>' : '') +
          '</div></div>';
      }).join('') + '</div>';
      return;
    }

    var msgs = state.messages.filter(function (m) { return m.waId === state.openThread; }).slice().reverse();
    var meta = threadMeta(msgs);
    var name = meta.clientName || meta.name || state.openThread;
    var selectMode = !!state.inboxSelectMode;

    var html = '<div class="wa-chat">';
    // Header: wapas, naam/number, select toggle
    html += '<div class="wa-chat-head">' +
      '<button class="wa-back" id="inbox-back" type="button" aria-label="Wapas">←</button>' +
      waAvatar(name, state.openThread) +
      '<div class="wa-chat-title"><b>' + esc(name) + '</b><span>' + esc(state.openThread) + '</span></div>' +
      '<button class="btn btn-small wa-head-btn" id="inbox-select-toggle" type="button">' +
      (selectMode ? 'Cancel' : 'Select') + '</button></div>';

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
    if (!msgs.length) html += '<p class="empty">Is chat mein abhi koi message nahi hai.</p>';
    var lastDay = '';
    msgs.forEach(function (m) {
      var day = waDayKey(m.createdAt);
      if (day !== lastDay) {
        lastDay = day;
        html += '<div class="wa-day"><span>' + esc(waDayLabel(m.createdAt)) + '</span></div>';
      }
      var out = m.direction === 'out';
      html += '<div class="wa-row ' + (out ? 'out' : 'in') + '">' +
        (selectMode ? '<input type="checkbox" class="inbox-check wa-check" value="' + m.id + '">' : '') +
        '<div class="wa-bubble ' + (out ? 'out' : 'in') + '">' + waBubbleBody(m) +
        '<span class="wa-time">' + esc(waClock(m.createdAt)) +
        (out ? ' <span class="wa-ticks">✓✓</span>' : '') + '</span></div>' +
        (selectMode ? '<button class="btn btn-small wa-del-one" data-inbox-delete="' + m.id + '" type="button">Delete</button>' : '') +
        '</div>';
    });
    html += '</div>';

    // Composer: attach + likhein + send (WhatsApp jaisa)
    var file = state.inboxFile;
    html += '<div class="wa-composer">' +
      '<div id="wa-file-chip" class="wa-file-chip"' + (file ? '' : ' hidden') + '>' +
      (file ? '📎 ' + esc(file.name) + ' (' + Math.max(1, Math.round(file.size / 1024)) + ' KB)' +
        ' <button id="wa-file-remove" type="button" aria-label="File hatayein">✕</button>' : '') + '</div>' +
      '<div class="wa-composer-row">' +
      '<button id="wa-attach-btn" class="wa-attach" type="button" aria-label="File lagayein" title="Tasveer ya PDF lagayein">📎</button>' +
      '<input type="file" id="wa-file-input" accept="image/jpeg,image/png,application/pdf" hidden>' +
      '<textarea id="wa-composer-text" rows="1" placeholder="Message likhein…">' + esc(state.inboxDraft || '') + '</textarea>' +
      '<button id="wa-send-btn" class="wa-send" type="button" aria-label="Bhejein" title="Bhejein">➤</button>' +
      '</div>' +
      '<div class="wa-composer-hint">Jawab API number se jayega — aap ka apna number client ko nahi milega. Tasveer (JPG/PNG, 5 MB tak) ya PDF (10 MB tak) laga sakte hain.</div>' +
      '</div></div>';

    el.innerHTML = html;
    var newBox = $('wa-messages');
    if (newBox && (state.inboxScrollBottom || nearBottom)) {
      newBox.scrollTop = newBox.scrollHeight;
    }
    state.inboxScrollBottom = false;
    autoGrowComposer();
    hydrateWaMedia();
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
    var res = await fetch(API_BASE + path, { method: 'POST', headers: headers, body: formData });
    if (res.status === 401) { showLogin('Session khatam ho gaya — dobara login karein.'); throw new Error('unauthorized'); }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
    return data;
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
    var btn = $('wa-send-btn');
    if (btn) { btn.disabled = true; btn.textContent = '…'; }
    try {
      if (file) {
        var fd = new FormData();
        fd.append('to', to);
        fd.append('caption', text);
        fd.append('file', file, file.name);
        await apiForm('/api/wa-reply-media', fd);
        toast('File bhej di.');
      } else {
        await api('/api/wa-reply', { method: 'POST', body: { to: to, text: text } });
        toast('Jawab bhej diya.');
      }
      state.inboxDraft = '';
      state.inboxFile = null;
      state.inboxScrollBottom = true;
      await loadInbox();
      var nt = $('wa-composer-text');
      if (nt) nt.focus();
    } catch (e) {
      if (e.message !== 'unauthorized') toast(e.message);
      if (btn) { btn.disabled = false; btn.textContent = '➤'; }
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
          '<p class="hint">Lead milte hi is SR ko WhatsApp alert jayega (template, lagbhag Rs 4). Number khali ho to alert nahi jayega — lead phir bhi milega.</p>';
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

  function switchTab(name) {
    // SRs have no SR Team tab — never let them open it.
    if (name === 'team' && isSr()) name = 'aaj';
    state.tab = name;
    var pushBtn = $('push-btn');
    if (pushBtn) pushBtn.addEventListener('click', async function () {
      try {
        if (!pushSupported()) { toast('Is browser mein notification nahi chalti. Dashboard ko Home Screen par add karke kholein.'); return; }
        var perm = await Notification.requestPermission();
        if (perm !== 'granted') { toast('Notification Allow karein, warna dashboard band honay par bell nahi bajegi.'); updatePushButton(); return; }
        pushSetupDone = true;
        await subscribePush();
        toast('Notification ON ho gaya — dashboard band ho tab bhi bell bajegi.');
      } catch (e) { toast('Notification ON nahi hua: ' + e.message); }
    });

    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.dataset.tab === name);
    });
    ['aaj', 'clients', 'team', 'history', 'inbox'].forEach(function (n) {
      $('tab-' + n).hidden = n !== name;
    });
    if (name === 'history') loadHistory().catch(function (e) { if (e.message !== 'unauthorized') toast(e.message); });
    if (name === 'inbox') loadInbox().catch(function (e) { if (e.message !== 'unauthorized') toast(e.message); });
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
    // Composer: Enter = bhejein, Shift+Enter = nayi line (WhatsApp jaisa).
    document.addEventListener('keydown', function (ev) {
      if (ev.target && ev.target.id === 'wa-composer-text' && ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        sendWaComposer();
      }
    });
    document.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'wa-composer-text') {
        state.inboxDraft = ev.target.value;
        autoGrowComposer();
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
      var code = $('login-password').value;
      var err = $('login-error');
      try {
        var data = await apiLogin(code);
        localStorage.setItem(TOKEN_KEY, data.token);
        // Who logged in? Admin (Ali) or one SR — the role decides the view.
        state.me = { role: data.role || 'admin', srId: data.srId || null,
          srName: data.srName || OWNER_NAME, srPhone: data.srPhone || OWNER_PHONE };
        err.hidden = true;
        await loadAll();
        showApp();
        setupPush(true);
      } catch (e) {
        err.textContent = e.message === 'unauthorized' ? 'Wrong password.' : e.message;
        err.hidden = false;
      }
    });

    $('logout-btn').addEventListener('click', async function () {
      await removePush();
      try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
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
      var bulk = ev.target.closest('[data-sr-alert-all]');
      if (bulk) { doSrBulkAlert(parseInt(bulk.dataset.srAlertAll, 10)); return; }
      if (ev.target.closest('#wa-send-btn')) { sendWaComposer(); return; }
      if (ev.target.closest('#wa-attach-btn')) {
        var fi = $('wa-file-input');
        if (fi) fi.click();
        return;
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
          await api('/api/wa-reply', { method: 'POST', body: { to: to, text: text } });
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
        if (!ids.length) { toast('Pehle message select karein.'); return; }
        if (!confirm(ids.length + ' message delete kar dein?')) return;
        try {
          await api('/api/wa-messages/delete', { method: 'POST', body: { ids: ids } });
          toast('Delete ho gaya.');
          state.inboxSelectMode = false;
          await loadInbox();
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
      var thread = ev.target.closest('[data-thread]');
      if (thread) {
        state.openThread = thread.dataset.thread;
        state.inboxSelectMode = false;
        state.inboxDraft = '';
        state.inboxFile = null;
        state.inboxScrollBottom = true;
        renderInbox();
        return;
      }
      if (ev.target.id === 'inbox-back') {
        state.openThread = null;
        state.inboxSelectMode = false;
        state.inboxDraft = '';
        state.inboxFile = null;
        renderInbox();
        return;
      }
      var release = ev.target.closest('[data-lead-release]');
      if (release) {
        var waId = release.dataset.leadRelease;
        try {
          await api('/api/lead-assignments/' + encodeURIComponent(waId) + '/release', { method: 'POST' });
          toast('Assign hata diya — lead wapas admin ke paas hai.');
          await loadInbox();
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

  // ---------- boot ----------------------------------------------------------

  bindEvents();
  tryResumeSession();

  // Expose pure helpers for Node unit tests (harmless in the browser).
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { normalizeWaNumber: normalizeWaNumber, waLink: waLink, fmtRs: fmtRs,
      fmtDate: fmtDate, daysBetween: daysBetween, bucketFor: bucketFor, freqLabel: freqLabel,
      reminderMessage: reminderMessage, srAlertMessage: srAlertMessage, srBulkAlertMessage: srBulkAlertMessage,
      checkNewIncoming: checkNewIncoming, resetInboxSoundState: resetInboxSoundState,
      waMediaLabel: waMediaLabel, waPreview: waPreview, waBubbleBody: waBubbleBody };
  }
})();
