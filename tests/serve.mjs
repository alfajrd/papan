// Manual dev server for Papan: node serve.mjs  → open the printed URLs (fake backend, data lives in memory until you stop it).
import { startServer, makePdf, makePng } from './harness.mjs';
const srv = await startServer({ port: Number(process.env.PORT || 8787) });
const { token } = await srv.rpc('papan_board_create', { p_name: 'Demo room' });
const pdf = await srv.putFile(await makePdf(3), { kind: 'pdf', name: 'Demo workbook.pdf', pages: 3 });
await srv.rpc('papan_board_start', { p_token: token, p_file: pdf });
console.log(`Board (student): ${srv.origin}/?mock=1&r=${token}`);
console.log(`Admin:           ${srv.origin}/admin/?mock=1   (in the browser console: localStorage.setItem('papan-mock-admin','admin@example.com'))`);
