/* Papan — Download PDF builder (pure: bytes in, bytes out). window.PapanExport in the browser, module.exports in Node.
   build({PDFLib, files: {fileId: {kind:'pdf'|'image', bytes, type?:'png'|'jpg'}}, pages, marks, title?}) → Promise<Uint8Array>
   Each workbook page becomes one page 1.5× as wide (2× with the Wide margin, o.wide): the original page (embedded as vector, not rasterised) + its margin.
   Note and blank pages are 1.5 × A4 width by A4 height. Hidden pages are left out. Marks are vector paths and text. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.PapanExport = factory(root.Papan);
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';
  var A4_W = 595.28, A4_H = 841.89;

  function hex(PDFLib, c) {
    var n = parseInt(String(c || '#000000').slice(1), 16);
    return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }

  // faint paper lines/grid/dots from x0 to FW units (W = points per unit; FW = 1.5, or 2 with the Wide margin)
  function drawPaper(PDFLib, page, paper, x0, W, H, FW) {
    var pp = P.paperOf(paper); paper = pp.pattern;
    if (pp.dark) page.drawRectangle({ x: x0 * W, y: 0, width: (FW - x0) * W, height: H, color: hex(PDFLib, P.BLACK) });
    var ink = pp.dark ? PDFLib.rgb(1, 1, 1) : PDFLib.rgb(0.165, 0.18, 0.29), lo = pp.dark ? 0.22 : 0.16, dop = pp.dark ? 0.4 : 0.28, step = (paper === 'lined' ? 0.035 : 0.025) * W, x1 = FW * W, t = 0.0012 * W, y;
    if (paper === 'lined' || paper === 'grid') {
      for (y = step; y < H; y += step) page.drawLine({ start: { x: x0 * W, y: H - y }, end: { x: x1, y: H - y }, thickness: t, color: ink, opacity: lo });
    }
    if (paper === 'grid') {
      for (var x = x0 * W + step; x < x1; x += step) page.drawLine({ start: { x: x, y: 0 }, end: { x: x, y: H }, thickness: t, color: ink, opacity: lo });
    }
    if (paper === 'dots') {
      for (y = step / 2; y < H; y += step) for (var dx = x0 * W + step / 2; dx < x1; dx += step)
        page.drawCircle({ x: dx, y: H - y, size: 0.0024 * W, color: ink, opacity: dop });
    }
  }

  function safeText(font, s) {
    var ok = font.getCharacterSet();
    return Array.from(String(s)).map(function (ch) { return ok.indexOf(ch.codePointAt(0)) >= 0 ? ch : '?'; }).join('');
  }

  function drawMarks(PDFLib, page, marks, W, H, font, pg, roomPaper) {
    marks.forEach(function (m) {
      if (m.deleted) return;
      var d = m.data, color = P.inkOn(d.color, P.onBlack(pg, roomPaper, P.markX(d)));
      if (m.kind === 'stroke') {
        var hl = d.tool === 'hl';
        page.drawSvgPath(P.strokePath(d.pts), { x: 0, y: H, scale: W, borderColor: hex(PDFLib, color), borderWidth: d.w,   // page units: drawSvgPath's scale (W) already applies to the line width
          borderOpacity: hl ? 0.35 : 1, borderLineCap: hl ? PDFLib.LineCapStyle.Butt : PDFLib.LineCapStyle.Round });
      } else if (m.kind === 'text') {
        String(d.text).split('\n').forEach(function (line, i) {
          if (!line) return;
          page.drawText(safeText(font, line), { x: d.x * W, y: H - (d.y + d.size * (0.95 + 1.2 * i)) * W, size: d.size * W, font: font, color: hex(PDFLib, color) });
        });
      }
    });
  }

  async function build(o) {
    var PDFLib = o.PDFLib, doc = await PDFLib.PDFDocument.create();
    var font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    var files = o.files || {}, srcDocs = {}, images = {}, FW = P.fullW(o.wide);
    var byPage = {};
    (o.marks || []).forEach(function (m) { (byPage[m.page] = byPage[m.page] || []).push(m); });
    for (var i = 0; i < o.pages.length; i++) {
      var pg = o.pages[i]; if (pg.hidden) continue;
      var f = files[pg.src], W = A4_W, H = A4_H, page, x0 = 0;
      if (pg.kind === 'pdf' && f) {
        if (!srcDocs[pg.src]) srcDocs[pg.src] = await PDFLib.PDFDocument.load(f.bytes, { ignoreEncryption: true });
        var emb = (await doc.embedPdf(srcDocs[pg.src], [pg.n - 1]))[0];
        W = emb.width; H = emb.height;
        page = doc.addPage([FW * W, H]); page.drawPage(emb, { x: 0, y: 0, width: W, height: H }); x0 = 1;
      } else if (pg.kind === 'image' && f) {
        if (!images[pg.src]) images[pg.src] = f.type === 'jpg' ? await doc.embedJpg(f.bytes) : await doc.embedPng(f.bytes);
        var img = images[pg.src];
        W = A4_W; H = A4_W * img.height / img.width;
        page = doc.addPage([FW * W, H]); page.drawImage(img, { x: 0, y: 0, width: W, height: H }); x0 = 1;
      } else {
        page = doc.addPage([FW * W, H]);
        x0 = (pg.kind === 'pdf' || pg.kind === 'image') ? 1 : 0;   // a file we could not load: keep its margin layout
      }
      drawPaper(PDFLib, page, pg.paper || o.paper || 'plain', x0, W, H, FW);
      if (pg.kind !== 'note') page.drawLine({ start: { x: W, y: 0 }, end: { x: W, y: H }, thickness: 0.0016 * W, color: PDFLib.rgb(0.35, 0.18, 0.16), opacity: 0.14 });
      drawMarks(PDFLib, page, byPage[pg.id] || [], W, H, font, pg, o.paper || 'plain');
    }
    if (o.title) doc.setTitle(o.title);
    doc.setProducer('Papan'); doc.setCreator('Papan');
    return doc.save({ updateFieldAppearances: false, updateMetadata: false });
  }

  return { build: build };
});
