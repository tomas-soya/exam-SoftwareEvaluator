import path from 'node:path';
import { startServer } from '../packages/service/src/http.mjs';

const root = path.resolve(process.argv[2] || '.');
const port = process.env.PORT === undefined ? undefined : Number(process.env.PORT);
const app = await startServer(root, { port });
console.log(`${app.service.config.title}: http://127.0.0.1:${app.server.address().port}`);
let closing = false;
async function close() { if (closing) return; closing = true; await app.close(); }
process.once('SIGINT', () => close().catch(error => { console.error(error.message); process.exitCode = 1; }));
process.once('SIGTERM', () => close().catch(error => { console.error(error.message); process.exitCode = 1; }));
