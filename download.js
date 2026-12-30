/* Papan — the Download PDF button: fetches the board's files, builds the PDF in the browser (export.js), saves it. */
(function () {
  'use strict';
  var S = window.__papan, P = window.Papan, btn = document.querySelector('#download');
  var libP = null;
  function pdfLib() {
    if (window.PDFLib) return Promise.resolve(window.PDFLib);
    if (!libP) libP = new Promise(function (ok, bad) {
      var s = document.createElement('script'); s.src = S.net.lib('pdf-lib');
      s.onload = function () { ok(window.PDFLib); }; s.onerror = function () { libP = null; bad(new Error('offline')); };
      document.head.appendChild(s);
    });
    return libP;
  }
  // WebP can't go into a PDF directly: redraw it as PNG
  async function toPng(blob) {
    var bmp = await createImageBitmap(blob), c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
    var png = await new Promise(function (ok) { c.toBlob(ok, 'image/png'); });
    return new Uint8Array(await png.arrayBuffer());
  }
  async function fileBytes(f) {
    var res = await fetch(S.net.fileUrl(f.path));
    if (!res.ok) throw new Error('fetch');
    var blob = await res.blob();
    if (f.kind === 'pdf') return { kind: 'pdf', bytes: new Uint8Array(await blob.arrayBuffer()) };
    if (/\.jpg$/.test(f.path)) return { kind: 'image', type: 'jpg', bytes: new Uint8Array(await blob.arrayBuffer()) };
    if (/\.png$/.test(f.path)) return { kind: 'image', type: 'png', bytes: new Uint8Array(await blob.arrayBuffer()) };
    return { kind: 'image', type: 'png', bytes: await toPng(blob) };
  }
  btn.onclick = async function () {
    if (!S.material || btn.disabled) return;
    var label = btn.querySelector('.lbl'), was = label ? label.textContent : '';
    btn.disabled = true; if (label) label.textContent = 'Preparing…';
    try {
      var PDFLib = await pdfLib();
      var used = {}; S.pages.forEach(function (p) { if (!p.hidden && p.src) used[p.src] = true; });
      var files = {};
      for (var i = 0; i < S.material.files.length; i++) {
        var f = S.material.files[i]; if (!used[f.id]) continue;
        try { files[f.id] = await fileBytes(f); } catch (_) { /* left blank in the export */ }
      }
      var bytes = await window.PapanExport.build({ PDFLib: PDFLib, files: files, pages: S.pages, marks: Array.from(S.marks.values()),
        paper: S.paper, wide: S.wide, title: (S.board && (S.board.title || S.board.name)) });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      a.download = P.fileName(S.board && S.board.name, new Date(), S.board && S.board.title);
      document.body.appendChild(a); a.click(); a.remove();
      window.__papanDownloadedAt = performance.now();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
    } catch (e) {
      S.notice('Could not make the PDF. Check your connection and try again.', 6000);
    } finally {
      btn.disabled = false; if (label) label.textContent = was;
    }
  };
  // a student closing the tab with writing on the board that they haven't downloaded since it last changed: the browser asks
  // "Leave site?" (browsers don't allow our own wording). Never for the tutor, never for an empty board.
  window.addEventListener('beforeunload', function (e) {
    if (S.admin || !S.material) return;
    var any = false; S.marks.forEach(function (m) { if (!m.deleted) any = true; });
    if (!any || (window.__papanDownloadedAt || 0) >= (S.changedAt || 0)) return;
    e.preventDefault(); e.returnValue = '';
  });
})();
