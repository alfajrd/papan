/* Dev-only backend adapter for / and /admin/ (loaded only on localhost with ?mock=1; dev/ and tests/ need not be deployed).
   Talks to tests/harness.mjs, which runs the real migration in PGlite and relays broadcasts/presence.
   Admin: localStorage 'papan-mock-admin' = an admin email makes this browser a signed-in admin. */
(function () {
  'use strict';
  var BUCKET = 'papan-board';
  var post = function (url, body) {
    return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  };
  var rid = function () { var s = ''; for (var i = 0; i < 16; i++) s += '0123456789abcdef'[Math.floor(Math.random() * 16)]; return s; };
  window.__PAPAN_MOCK_NET = {
    rpc: function (fn, args) {
      return post('/__mock/rpc', { fn: fn, args: args || {}, email: localStorage.getItem('papan-mock-admin') || null })
        .then(function (r) { return r.json(); })
        .then(function (o) { if (o.error) throw new Error(o.error); return o.data; });
    },
    isAdmin: function () { return Promise.resolve(!!localStorage.getItem('papan-mock-admin')); },
    signIn: function (email, password) {
      if (!password) return Promise.reject(new Error('Invalid login credentials'));
      localStorage.setItem('papan-mock-admin', email); return Promise.resolve();
    },
    signOut: function () { localStorage.removeItem('papan-mock-admin'); return Promise.resolve(); },
    channel: function (token, h) {
      var ch = 'papan:' + token, client = rid(), meta = null;
      var es = new EventSource('/__mock/events?ch=' + encodeURIComponent(ch) + '&client=' + client);
      es.onmessage = function (e) {
        var m = JSON.parse(e.data);
        if (m.type === 'broadcast' && h.onBroadcast) h.onBroadcast(m.event, m.payload);
        else if (m.type === 'presence' && h.onPresence) h.onPresence(m.list);
        else if (m.type === 'status') { if (meta) post('/__mock/track', { ch: ch, client: client, meta: meta }); if (h.onStatus) h.onStatus('SUBSCRIBED'); }
      };
      es.onerror = function () { if (h.onStatus) h.onStatus('CHANNEL_ERROR'); };
      return {
        send: function (event, payload) { return post('/__mock/send', { ch: ch, event: event, payload: payload, from: client }); },
        track: function (m) { meta = m; return post('/__mock/track', { ch: ch, client: client, meta: m }); },
        leave: function () { es.close(); }
      };
    },
    upload: function (path, blob) {
      return fetch('/__mock/storage/' + BUCKET + '/' + path, { method: 'PUT', headers: { 'content-type': blob.type || 'application/octet-stream' }, body: blob })
        .then(function (r) { if (!r.ok) throw new Error('upload failed'); });
    },
    remove: function (paths) {
      return Promise.all(paths.map(function (p) { return fetch('/__mock/storage/' + BUCKET + '/' + p, { method: 'DELETE' }); })).then(function () {});
    },
    fileUrl: function (path) { return '/__mock/storage/' + BUCKET + '/' + path; },
    from: function (table) {   // unused by Papan (kept for the adapter's shape)
      return { select: function () { return { order: function () {
        var rows = JSON.parse(localStorage.getItem('papan-mock-clients') || '[{"id":"11111111-1111-4111-8111-111111111111","name":"Sarah Lee"}]');
        return Promise.resolve({ data: [], error: null });
      } }; } };
    },
    lib: function (name) {
      return { pdfjs: '/__lib/pdfjs-dist/build/pdf.min.mjs', 'pdfjs-worker': '/__lib/pdfjs-dist/build/pdf.worker.min.mjs',
        'pdf-lib': '/__lib/pdf-lib/dist/pdf-lib.min.js' }[name];
    }
  };
})();
