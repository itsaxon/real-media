/**
 * Small, dependency-free helpers shared by the local generation proxy.
 * Nothing in this file knows about API keys; adapters pass secrets in only
 * when they need to redact upstream error text.
 */
import { Buffer } from 'node:buffer';

export class ApiError extends Error {
  constructor(code, message, status = 400, headers = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.headers = headers;
  }
}

export function json(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

export function sendError(res, err) {
  const e = err instanceof ApiError
    ? err
    : new ApiError('PROVIDER_ERROR', '服务器内部错误', 500);
  if (e.headers && !res.headersSent) {
    for (const [k, v] of Object.entries(e.headers)) res.setHeader(k, v);
  }
  json(res, e.status || 400, { error: { code: e.code, message: e.message } });
}

/**
 * Reads a JSON request body with a hard byte ceiling. Oversized bodies are
 * discarded instead of buffered so a LAN client cannot exhaust memory.
 */
export function readJsonBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '').toLowerCase();
    if (type && !type.includes('application/json')) {
      reject(new ApiError('BAD_REQUEST', '请求体必须是 application/json', 415));
      return;
    }
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new ApiError('BAD_REQUEST', `请求体超过 ${Math.round(limitBytes / 1024)} KB 上限`, 413));
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        reject(new ApiError('BAD_REQUEST', '请求体不能为空', 400));
        return;
      }
      try {
        const value = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          reject(new ApiError('BAD_REQUEST', '请求体必须是 JSON 对象', 400));
          return;
        }
        resolve(value);
      } catch {
        reject(new ApiError('BAD_REQUEST', '请求体不是合法 JSON', 400));
      }
    });
    req.on('error', () => reject(new ApiError('BAD_REQUEST', '读取请求体失败', 400)));
  });
}

export function joinUrl(base, path) {
  return `${String(base).replace(/\/+$/, '')}/${String(path).replace(/^\/+/, '')}`;
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError('BAD_REQUEST', '任务已取消', 499));
      return;
    }
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new ApiError('BAD_REQUEST', '任务已取消', 499));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readTextLimited(res, maxBytes) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new ApiError('PROVIDER_ERROR', '上游响应体过大', 502);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * JSON request with a timeout and an optional caller-owned abort signal.
 * Returns the HTTP status even for non-2xx responses so adapters can map it.
 */
export async function fetchJson(url, {
  method = 'GET',
  headers = {},
  body,
  timeoutMs = 120000,
  signal = null,
  maxBytes = 40 * 1024 * 1024,
} = {}) {
  const controller = new AbortController();
  let timedOut = false;
  let externalAbort = false;
  const onAbort = () => {
    externalAbort = true;
    controller.abort();
  };
  if (signal) {
    if (signal.aborted) throw new ApiError('BAD_REQUEST', '任务已取消', 499);
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await fetch(url, {
      method,
      headers,
      body: body === undefined
        ? undefined
        : (isFormData || typeof body === 'string' ? body : JSON.stringify(body)),
      signal: controller.signal,
    });
    const text = await readTextLimited(res, maxBytes);
    let parsed = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = null; }
    }
    return { status: res.status, headers: res.headers, text, json: parsed };
  } catch (err) {
    if (timedOut) throw new ApiError('TIMEOUT', '上游请求超时', 504);
    if (externalAbort || signal?.aborted) throw new ApiError('BAD_REQUEST', '任务已取消', 499);
    if (err instanceof ApiError) throw err;
    throw new ApiError('PROVIDER_ERROR', '无法连接上游服务，请检查网络或 Base URL', 502);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Download generated bytes. Used to take ownership of upstream URL results. */
export async function fetchBuffer(url, {
  timeoutMs = 30000,
  signal = null,
  maxBytes = 32 * 1024 * 1024,
} = {}) {
  const controller = new AbortController();
  let timedOut = false;
  let externalAbort = false;
  const onAbort = () => {
    externalAbort = true;
    controller.abort();
  };
  if (signal) {
    if (signal.aborted) throw new ApiError('BAD_REQUEST', '任务已取消', 499);
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok) {
      throw new ApiError('PROVIDER_ERROR', `下载生成图片失败（HTTP ${res.status}）`, 502);
    }
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.body) throw new ApiError('PROVIDER_ERROR', '上游返回了空图片', 502);
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new ApiError('PROVIDER_ERROR', '生成图片超过大小上限', 502);
      }
      chunks.push(Buffer.from(value));
    }
    return { buffer: Buffer.concat(chunks), contentType: type };
  } catch (err) {
    if (timedOut) throw new ApiError('TIMEOUT', '下载生成图片超时', 504);
    if (externalAbort || signal?.aborted) throw new ApiError('BAD_REQUEST', '任务已取消', 499);
    if (err instanceof ApiError) throw err;
    throw new ApiError('PROVIDER_ERROR', '下载生成图片失败', 502);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function decodeBase64(value) {
  const raw = String(value || '').replace(/\s+/g, '');
  if (!raw) return null;
  const buffer = Buffer.from(raw, 'base64');
  return buffer.length ? buffer : null;
}

export function parseDataUrl(value) {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(String(value || ''));
  if (!match) return null;
  const buffer = decodeBase64(match[2]);
  return buffer ? { buffer, mime: match[1].toLowerCase() } : null;
}

export function sniffImageMime(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  if (buffer.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  return null;
}

/** Reads intrinsic dimensions for the formats the built-in adapters return. */
export function imageDimensions(buffer) {
  if (!buffer || buffer.length < 24) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buffer.length) {
      if (buffer[i] !== 0xff) { i += 1; continue; }
      const marker = buffer[i + 1];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01
        || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      if (i + 4 > buffer.length) break;
      const length = buffer.readUInt16BE(i + 2);
      if (length < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf
        && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) };
      }
      i += 2 + length;
    }
  }
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buffer.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buffer.length >= 30) {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
      };
    }
    if (chunk === 'VP8 ' && buffer.length >= 30) {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      };
    }
    if (chunk === 'VP8L' && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return {
        width: 1 + (bits & 0x3fff),
        height: 1 + ((bits >> 14) & 0x3fff),
      };
    }
  }
  return null;
}

/**
 * Removes the API key (and common key-looking tokens) from any text that may
 * travel to the browser or the terminal. Upstream messages are untrusted.
 */
export function redact(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      out = out.split(secret).join('[redacted]');
    }
  }
  out = out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9._-]{6,}\b/g, 'sk-[redacted]')
    .replace(/\b(ARK_API_KEY)\s*[=:]\s*\S+/gi, '$1=[redacted]');
  return out.length > 500 ? `${out.slice(0, 500)}…` : out;
}

export function roundCny(value) {
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 10000) / 10000;
}

export function clampProgress(value) {
  return Math.min(0.99, Math.max(0, value));
}

/** Base seed + image index, kept in the provider's [0, 2147483647] range. */
export function seedForIndex(seed, index) {
  if (seed === null || seed === undefined || seed === '') return null;
  const base = Number(seed);
  if (!Number.isFinite(base)) return null;
  return (Math.trunc(base) + (Number(index) || 0)) % 2147483648;
}

/**
 * Content-Disposition for "download original": provider + model + sequence in
 * the filename. ASCII-safe filename plus RFC 5987 filename* when the model id
 * contains non-ASCII characters. The image bytes and MIME stay untouched.
 */
export function imageDownloadDisposition(providerId, modelId, index, mime) {
  const extByMime = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/gif': 'gif',
  };
  const ext = extByMime[String(mime || '').toLowerCase()] || 'bin';
  const cleanPart = (value, fallback) => {
    const text = String(value ?? fallback)
      .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 80);
    return text || fallback;
  };
  const provider = cleanPart(providerId, 'provider');
  const model = cleanPart(modelId, 'model');
  const seq = String((Number(index) || 0) + 1).padStart(2, '0');
  const utf8Name = `real-media_${provider}_${model}_${seq}.${ext}`;
  let asciiName = utf8Name
    .replace(/[^\x20-\x7e]/g, '-')
    .replace(/-+/g, '-');
  if (!/[a-z0-9]/i.test(asciiName)) asciiName = `real-media_image_${seq}.${ext}`;
  const encoded = encodeURIComponent(utf8Name)
    .replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  const needsStar = /[^\x20-\x7e]/.test(utf8Name);
  return needsStar
    ? `attachment; filename="${asciiName}"; filename*=UTF-8''${encoded}`
    : `attachment; filename="${asciiName}"`;
}

/** Bounded-concurrency map used for multi-image requests. */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}