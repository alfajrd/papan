-- Papan: clear material + marks 7 days after the last edit, hourly (needs the pg_cron extension).
-- Run after schema.sql. Old PDF files are removed by the admin page (see that migration's header).
select cron.schedule('papan-board-sweep', '17 * * * *', 'select public.papan_board_sweep()');
