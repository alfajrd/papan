/* Papan — backend adapter shared by the board (index.html) and the admin page (admin/).
   PapanNet.create() → { rpc, isAdmin, signIn, signOut, channel, upload, remove, fileUrl, from, lib }.
   Uses the dev mock (dev/mock-net.js → window.__PAPAN_MOCK_NET) when a page loaded it, else supabase-js. */
(function () {
  'use strict';
  var CONF = window.PAPAN_CONFIG || {};   // config.js
  var SUPABASE_URL = CONF.supabaseUrl, SUPABASE_ANON_KEY = CONF.supabaseAnonKey;
  var BUCKET = 'papan-board';
  var CDN = 'https://cdn.jsdelivr.net/npm/';
  var LIBS = { pdfjs: CDN + 'pdfjs-dist@4.10.38/build/pdf.min.mjs', 'pdfjs-worker': CDN + 'pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
    'pdf-lib': CDN + 'pdf-lib@1.17.1/dist/pdf-lib.min.js' };
  var sb = null;
  var client = function () {
    if (!sb && window.supabase) sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
    if (!sb) throw new Error('offline');
    return sb;
  };
  var rid = function () { var s = ''; for (var i = 0; i < 16; i++) s += '0123456789abcdef'[Math.floor(Math.random() * 16)]; return s; };

  var real = {
    rpc: function (fn, args) {
      return client().rpc(fn, args || {}).then(function (r) { if (r.error) throw new Error(r.error.message); return r.data; });
    },
    isAdmin: function () {
      // only decides what the UI shows; the database checks admin rights itself (table papan_admins)
      return client().auth.getSession().then(function (r) {
        if (!(r.data && r.data.session)) return false;
        return client().rpc('papan_is_admin').then(function (x) { return x.data === true; });
      }).catch(function () { return false; });
    },
    signIn: function (email, password) {
      return client().auth.signInWithPassword({ email: email, password: password }).then(function (r) { if (r.error) throw new Error(r.error.message); });
    },
    signOut: function () { return client().auth.signOut(); },
    // one Realtime channel per room: broadcast (not echoed to the sender) + presence
    channel: function (token, h) {
      var key = rid(), meta = null;
      var ch = client().channel('papan:' + token, { config: { broadcast: { self: false }, presence: { key: key } } });
      ch.on('broadcast', { event: '*' }, function (m) { if (h.onBroadcast) h.onBroadcast(m.event, m.payload); });
      ch.on('presence', { event: 'sync' }, function () {
        if (!h.onPresence) return;
        var st = ch.presenceState(), list = [];
        Object.keys(st).forEach(function (k) { if (st[k][0]) list.push(st[k][0]); });
        h.onPresence(list);
      });
      ch.subscribe(function (status) {
        if (status === 'SUBSCRIBED' && meta) ch.track(meta);
        if (h.onStatus) h.onStatus(status);
      });
      return {
        send: function (event, payload) { return ch.send({ type: 'broadcast', event: event, payload: payload }); },
        track: function (m) { meta = m; return ch.track(m); },
        leave: function () { return client().removeChannel(ch); }
      };
    },
    upload: function (path, blob) {
      return client().storage.from(BUCKET).upload(path, blob, { contentType: blob.type, upsert: false })
        .then(function (r) { if (r.error) throw new Error(r.error.message); });
    },
    remove: function (paths) {
      return client().storage.from(BUCKET).remove(paths).then(function (r) { if (r.error) throw new Error(r.error.message); });
    },
    fileUrl: function (path) { return SUPABASE_URL + '/storage/v1/object/public/' + BUCKET + '/' + path; },
    from: function (table) { return client().from(table); },
    lib: function (name) { return LIBS[name]; }
  };

  window.PapanNet = { create: function () { return window.__PAPAN_MOCK_NET || real; } };
})();
