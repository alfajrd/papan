/* Papan — page controls: + Add note page, + Add page, Remove (empty note/blank pages), Hide / Show. Anyone in the room may use them. */
(function () {
  'use strict';
  var S = window.__papan, pagesEl = document.querySelector('#pages');

  async function change(fn, args) {
    if (!S.material) return;
    var r = await S.tools.save(fn, Object.assign({ p_token: S.token, p_material: S.material.id }, args));
    if (r && r.ok && Array.isArray(r.pages)) { S.pages = r.pages; S.render(); S.send('pages', { pages: r.pages }); }
    else if (r && r.reason === 'not_empty') S.notice('This page has notes on it. Erase them first.', 4000);
    else if (r && r.reason === 'not_removable') S.notice('This page cannot be removed.', 4000);
  }

  pagesEl.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var wrap = b.closest('.page-wrap'), page = wrap && wrap.querySelector('.page'), id = page && page.dataset.id;
    if (b.classList.contains('add-note')) change('papan_board_add_page', { p_after: id, p_kind: 'note' });
    else if (b.id === 'add-page') change('papan_board_add_page', { p_after: null, p_kind: 'blank' });
    else if (b.classList.contains('rm-page')) change('papan_board_remove_page', { p_page: id });
    else if (b.classList.contains('hide-page')) change('papan_board_hide_pages', { p_ids: [id], p_hidden: true });
    else if (b.classList.contains('show-pages')) change('papan_board_hide_pages', { p_ids: b.closest('.hidden-strip').dataset.ids.split(','), p_hidden: false });
  });
  // the board title (toolbar): shared, saved with the board, used as the Download PDF file name
  var ti = document.querySelector('#board-title');
  async function saveTitle() {
    if (!S.material || !S.board) return;
    var v = ti.value.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (v === (S.board.title || '')) return;
    S.board.title = v || null;
    var r = await S.tools.save('papan_board_set_title', { p_token: S.token, p_material: S.material.id, p_title: v });
    if (r && r.ok) S.send('title', { title: r.title });
  }
  ti.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); ti.blur(); }
    else if (e.key === 'Escape') { ti.value = (S.board && S.board.title) || ''; ti.blur(); }
    e.stopPropagation();   // typing a title must not switch tools
  });
  ti.addEventListener('blur', saveTitle);
  S.on('title', function (pl) {
    if (!S.board || !pl) return;
    S.board.title = pl.title || null;
    if (document.activeElement !== ti) ti.value = pl.title || '';
  });
})();
