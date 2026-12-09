import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorDetailPayload, FLOOR_COUNT } from './src/data.js';

const __filename = fileURLToPath(import.meta.url);
const root = path.dirname(__filename);
const requestedPort = Number(process.env.PORT || 4173);

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.txt', 'text/plain; charset=utf-8']
]);

function sendJson(response, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...headers
  });
  response.end(body);
}

function serveStatic(request, response, pathname) {
  const relativePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.resolve(root, '.' + relativePath);

  if (!filePath.startsWith(root + path.sep) && filePath !== root) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Forbidden');
    return;
  }

  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    response.writeHead(200, {
      'Content-Type': MIME.get(ext) || 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(filePath).pipe(response);
  });
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || '127.0.0.1'}`);
  const { pathname } = url;

  if (request.method === 'GET' && pathname === '/api/health') {
    sendJson(response, 200, { ok: true, floors: FLOOR_COUNT, connections: 80 });
    return;
  }

  const detailMatch = pathname.match(/^\/api\/floors\/(\d+)\/detail$/);
  if (request.method === 'GET' && detailMatch) {
    const floor = Number(detailMatch[1]);
    if (!Number.isInteger(floor) || floor < 1 || floor > FLOOR_COUNT) {
      sendJson(response, 400, { error: 'Invalid floor', floor });
      return;
    }

    const delay = Math.min(5000, Math.max(0, Number(url.searchParams.get('delay') || 0)));
    const fail = url.searchParams.get('fail') === '1';

    setTimeout(() => {
      if (fail) {
        sendJson(response, 500, { error: 'Injected floor detail failure', floor });
        return;
      }
      sendJson(response, 200, floorDetailPayload(floor));
    }, delay);
    return;
  }

  if (request.method === 'GET') {
    serveStatic(request, response, pathname);
    return;
  }

  response.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('Method not allowed');
});

server.listen(requestedPort, '127.0.0.1', () => {
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : requestedPort;
  console.log(`Park guide server listening on http://127.0.0.1:${actualPort}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
