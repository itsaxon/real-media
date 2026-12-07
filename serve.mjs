#!/usr/bin/env node
/**
 * Zero-dependency server for REAL MEDIA.
 *
 *   Static files:  GET/HEAD, MIME, ETag + gzip/brotli for text, long cache for fingerprinted names.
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
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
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

// Text is compressed on the fly and kept in memory; binary formats are already compressed.
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt']);
// Only a name that already carries a content fingerprint may be cached as immutable.
const FINGERPRINT = /\.[0-9a-f]{8,}\.[a-z0-9]+$/i;
const COMPRESS_MIN = 1024;
const compressed = new Map();
const COMPRESS_CACHE_MAX = 64;

function encodingFor(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/.test(ae)) return 'br';
  if (/\bgzip\b/.test(ae)) return 'gzip';
  return '';
}

function compressedBody(full, info, ext, encoding) {
  if (!encoding || !COMPRESSIBLE.has(ext) || info.size < COMPRESS_MIN) return null;
  const key = `${full}\0${info.size}\0${Math.floor(info.mtimeMs)}\0${encoding}`;
  const hit = compressed.get(key);
  if (hit) return hit;
  const raw = readFileSync(full);
  const out = encoding === 'br'
    ? brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } })
    : gzipSync(raw, { level: 6 });
  if (compressed.size >= COMPRESS_CACHE_MAX) compressed.clear();
  compressed.set(key, out);
  return out;
}

function cacheControl(ext, full) {
  if (ext === '.html') return 'no-cache';
  if (FINGERPRINT.test(full)) return 'public, max-age=31536000, immutable';
  // No fingerprint means the name can keep the same bytes across a deploy, so the
  // browser must revalidate: the ETag below turns that into a cheap 304. A max-age
  // here would hide every edit (authored on this machine) for up to an hour.
  return 'no-cache';
}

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
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const headers = {
      'Content-Type': type,
      'Cache-Control': cacheControl(ext, full),
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
    };
    if (COMPRESSIBLE.has(ext)) headers.Vary = 'Accept-Encoding';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const encoding = encodingFor(req);
    const packed = compressedBody(full, info, ext, encoding);
    if (packed) {
      headers['Content-Encoding'] = encoding;
      headers['Content-Length'] = packed.length;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(packed);
      return;
    }
    headers['Content-Length'] = info.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(full).pipe(res);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`REAL MEDIA → http://${HOST}:${PORT}`);
  console.log('Static files + local /api proxy. Press Ctrl+C to stop.');
});