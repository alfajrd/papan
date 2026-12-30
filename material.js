/* Papan — putting material on a board (tutor only): used by the admin room list and the board's Board menu.
   PapanMaterial.start(net, token, file|null, opts) · addFile(net, token, material, afterPageId|null, file, opts) · clear(net, token, opts)
   · remove(net, token, opts) · shrinkImage(blob) → Blob · sweep(net) · message(err) → text for the person.
   opts.send(event, payload): broadcast on an open channel; without it a short-lived channel is opened. */
(function () {
  'use strict';
  var PDF_MAX = 26214400, IMG_MAX = 5242880, LONG = 2400;
  var TYPES = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  var MESSAGES = {
    too_big: 'This PDF is over 25 MB. Make it smaller with a PDF compressor and try again.',
    'too_big:image': 'This image is over 5 MB even after shrinking it. Try a smaller screenshot.',
    not_supported: 'Only PDF, PNG, JPG or WebP files can be added.',
    bad_pdf: 'This PDF could not be opened. Is it damaged or password-protected?',
    'too_many:pages': 'A board can have up to 300 pages.',
    'too_many:files': 'A board can have up to 50 PDFs and images.',
    'bad:file': 'This file could not be added.',
    not_admin: 'Sign in as an admin to change the material.',
    gone: 'The board changed meanwhile. Try again.'
  };
  function message(e) {
    var m = String((e && e.message) || e || '');
    if (MESSAGES[m]) return MESSAGES[m];
    var k = Object.keys(MESSAGES).find(function (key) { return m.indexOf(key) >= 0; });
    return k ? MESSAGES[k] : 'Something went wrong (' + m + '). Check your connection and try again.';
  }
  var fail = function (code) { return Promise.reject(new Error(code)); };
  var uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return '0123456789abcdef'[Math.floor(Math.random() * 16)]; });
  };
  var cleanName = function (f, fallback) { var n = String((f && f.name) || '').trim(); return (!n || /^image\.(png|jpe?g|webp)$/i.test(n) ? fallback : n).slice(0, 200); };

  var pdfjsP = null;
  function pages(net, blob) {
    if (!pdfjsP) pdfjsP = import(net.lib('pdfjs')).then(function (m) { m.GlobalWorkerOptions.workerSrc = net.lib('pdfjs-worker'); return m; });
    return pdfjsP.then(function (m) { return blob.arrayBuffer().then(function (b) { return m.getDocument({ data: new Uint8Array(b) }).promise; }); })
      .then(function (doc) { var n = doc.numPages; doc.destroy(); return n; }, function () { throw new Error('bad_pdf'); });
  }

  function toBlob(canvas, type, q) { return new Promise(function (ok) { canvas.toBlob(ok, type, q); }); }
  // at most 2400 px on the long side, WebP q0.85 (JPEG where the browser can't write WebP), ≤ 5 MB
  function shrinkImage(blob) {
    return createImageBitmap(blob).then(function (bmp) {
      var s = Math.min(1, LONG / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
      var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      return toBlob(c, 'image/webp', 0.85).then(function (b) {
        if (b && b.type === 'image/webp' && b.size <= IMG_MAX) return b;
        return toBlob(c, 'image/jpeg', 0.85).then(function (j) { if (!j || j.size > IMG_MAX) throw new Error('too_big:image'); return j; });
      });
    }, function () { throw new Error('not_supported'); });
  }

  // check, measure, upload → the file description the database expects
  function prepare(net, file) {
    var t = file && TYPES[file.type];
    if (!t) return fail('not_supported');
    if (t === 'pdf') {
      if (file.size > PDF_MAX) return fail('too_big');
      return pages(net, file).then(function (n) {
        if (n > 300) throw new Error('too_many:pages');
        return upload(net, file, 'pdf', { name: cleanName(file, 'Document.pdf'), kind: 'pdf', pages: n, bytes: file.size });
      });
    }
    return shrinkImage(file).then(function (b) {
      return upload(net, b, TYPES[b.type], { name: cleanName(file, 'Screenshot'), kind: 'image', pages: 1, bytes: b.size });
    });
  }
  function upload(net, blob, ext, desc) {
    desc.path = uuid() + '.' + ext;
    return net.upload(desc.path, blob).then(function () { return desc; });
  }

  // tell everyone on the board to reload
  function broadcast(net, token, opts) {
    if (opts && opts.send) return Promise.resolve(opts.send('material', {})).catch(function () {});
    return new Promise(function (done) {
      var ch, sent = false;
      var go = function () { if (sent) return; sent = true; Promise.resolve(ch && ch.send('material', {})).catch(function () {}).then(function () { setTimeout(function () { try { ch.leave(); } catch (e) {} done(); }, 300); }); };
      try { ch = net.channel(token, { onStatus: function (s) { if (s === 'SUBSCRIBED') go(); } }); } catch (e) { return done(); }
      setTimeout(go, 4000);
    });
  }

  // remove files the database has queued for deletion (SQL can't delete Storage objects); failures retry next time
  function sweep(net) {
    return net.rpc('papan_board_storage', {}).then(function (s) {
      var t = (s && s.trash) || [];
      if (!t.length) return s;
      return net.remove(t).then(function () { return net.rpc('papan_board_trash_done', { p_paths: t }); }).then(function () { return s; });
    }).catch(function () { return null; });
  }

  function start(net, token, file, opts) {
    return (file ? prepare(net, file) : Promise.resolve(null))
      .then(function (desc) { return net.rpc('papan_board_start', { p_token: token, p_file: desc }); })
      .then(function (r) { sweep(net); return broadcast(net, token, opts).then(function () { return r; }); });
  }
  function addFile(net, token, material, after, file, opts) {
    return prepare(net, file)
      .then(function (desc) {
        return net.rpc('papan_board_add_file', { p_token: token, p_material: material, p_after: after || null, p_file: desc }).then(function (r) {
          if (r && r.ok === false) { net.remove([desc.path]).catch(function () {}); throw new Error(r.reason || 'gone'); }
          return r;
        }, function (e) { net.remove([desc.path]).catch(function () {}); throw e; });
      })
      .then(function (r) { return broadcast(net, token, opts).then(function () { return r; }); });
  }
  function clear(net, token, opts) {
    return net.rpc('papan_board_clear', { p_token: token }).then(function () { sweep(net); return broadcast(net, token, opts); });
  }
  function remove(net, token, opts) {
    return net.rpc('papan_board_delete', { p_token: token }).then(function () { sweep(net); return broadcast(net, token, opts); });
  }

  window.PapanMaterial = { start: start, addFile: addFile, clear: clear, remove: remove, shrinkImage: shrinkImage, sweep: sweep, message: message,
    PDF_MAX: PDF_MAX, IMG_MAX: IMG_MAX };
})();
