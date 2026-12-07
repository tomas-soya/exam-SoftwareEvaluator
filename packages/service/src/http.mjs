import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createService } from './index.mjs';
import { requireValue } from '../../contracts/src/index.mjs';

const webRoot = fileURLToPath(new URL('../../web/public/', import.meta.url));
async function readJson(request) {
  requireValue(request.headers['content-type']?.split(';')[0] === 'application/json', 'JSON content type required', 415);
  let size = 0; const chunks = [];
  for await (const chunk of request) { size += chunk.length; requireValue(size <= 256 * 1024, 'Request too large', 413); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}
export async function startServer(projectRoot, { port, host = '127.0.0.1', databasePath, adapter } = {}) {
  // Single-user local service. LAN/public hosting is a separate future feature.
  requireValue(host === '127.0.0.1', 'This release supports loopback hosting only');
  const service = await createService(projectRoot, { databasePath, adapter });
  const send = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const actualPort = server.address().port;
      requireValue([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`].includes(req.headers.host), 'Invalid host', 403);
      const base = `http://${req.headers.host}`;
      if (req.headers.origin) requireValue(req.headers.origin === base, 'Origin rejected', 403);
      requireValue(req.headers['sec-fetch-site'] !== 'cross-site', 'Cross-site request rejected', 403);
      const url = new URL(req.url, base);
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      const method = req.method;
      let value;
      if (method === 'GET' && url.pathname === '/api/catalog') value = service.catalog();
      else if (method === 'GET' && url.pathname === '/api/sessions') value = service.listSessions();
      else if (method === 'GET' && url.pathname === '/api/wrong') value = service.wrongQuestions();
      else if (method === 'POST' && url.pathname === '/api/sessions') value = service.createSession((await readJson(req)).paperId);
      else if (parts[0] === 'api' && parts[1] === 'sessions' && parts[2]) {
        const id = parts[2];
        if (method === 'GET' && parts.length === 3) value = service.resumeSession(id);
        else if (method === 'PUT' && parts[3] === 'draft' && parts.length === 4) {
          const body = await readJson(req); value = service.saveDraft(id, body.questionId, body.answer);
        } else if (method === 'POST' && parts[3] === 'submit' && parts.length === 4) { await readJson(req); value = await service.submitSession(id); }
        else if (method === 'POST' && parts[3] === 'regrade' && parts.length === 4) { await readJson(req); value = await service.regradeSession(id); }
        else if (method === 'GET' && parts[3] === 'report' && parts.length === 4) value = service.getReport(id);
        else if (method === 'GET' && parts[3] === 'assets' && parts.length === 5) {
          const file = service.assetPath(id, `assets/${parts[4]}`);
          const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }[path.extname(file)];
          res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(file)); return;
        } else throw Object.assign(new Error('Not found'), { status: 404 });
      } else {
        const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
        requireValue(method === 'GET' && files[url.pathname], 'Not found', 404);
        const [file, mime] = files[url.pathname]; res.writeHead(200, { 'Content-Type': mime }); res.end(fs.readFileSync(path.join(webRoot, file))); return;
      }
      send(res, 200, { data: value });
    } catch (error) { send(res, error.status || 500, { error: error.status ? error.message : 'Internal server error' }); }
  });
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port ?? service.config.port, host, resolve); }); }
  catch (error) { await service.close(); throw error; }
  return { server, service, async close() { await new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())); await service.close(); } };
}
