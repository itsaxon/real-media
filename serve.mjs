#!/usr/bin/env node
/**
 * Zero-dependency server for REAL MEDIA.
 *
 *   Static files:  GET/HEAD, MIME + cache behaviour unchanged.
 *   Local proxy:   /api/* → server/api.mjs (generation providers live there).
 *
 *   node serve.mjs            -> http://127.0.0.1:4173
 *   PORT=8080 node serve.mjs  -> pick another port
 *   HOST=0.0.0.0 node serve.mjs -> expose to the LAN (spend/rate limits apply)
 *
 * The proxy reads API keys only from process.env. Keys never reach the browser,
 * logs, disk or git. See server/adapters/* for verified upstream endpoints.
 */
import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './server/api.mjs';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveRequest(url) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(url, `http://${HOST}`).pathname);
  } catch {
    return null;
  }
  if (pathname === '/' || pathname === '/index.html') return join(ROOT, 'index.html');
  if (pathname === '/legal' || pathname === '/legal/') return join(ROOT, 'legal.html');
  // Strip query/hash already handled by URL; keep paths inside the project.
  const rel = normalize(pathname).replace(/^([/\\])+/, '');
  const target = resolve(ROOT, rel);
  if (!target.startsWith(ROOT + (ROOT.endsWith('\\') ? '' : '\\')) && target !== ROOT) return null;
  return target;
}

function isApiRequest(url) {
  try {
    const pathname = new URL(url, 'http://localhost').pathname;
    return pathname === '/api' || pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  // Local generation proxy (JSON only; it owns its own method/error handling).
  if (isApiRequest(req.url)) {
    await handleApi(req, res);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }
  const file = resolveRequest(req.url);
  if (!file) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  let stat;
  try {
    stat = statSync(file);
    if (stat.isDirectory()) {
      const index = join(file, 'index.html');
      stat = statSync(index);
      return send(index, stat);
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  send(file, stat);

  function send(full, info) {
    const ext = extname(full).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': type,
      'Content-Length': info.size,
      // HTML/JS/CSS/JSON stay fresh while editing; media and fonts can cache for a day.
      'Cache-Control': ['.html', '.js', '.css', '.json'].includes(ext)
        ? 'no-cache'
        : 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(full).pipe(res);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`REAL MEDIA → http://${HOST}:${PORT}`);
  console.log('Static files + local /api proxy. Press Ctrl+C to stop.');
});
