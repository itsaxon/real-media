/**
 * HTTP API for the local generation proxy. Frozen routes:
 *
 *   GET  /api/providers
 *   POST /api/providers/reload
 *   POST /api/providers/test        {providerId}
 *   GET  /api/providers/config
 *   POST /api/providers/config      {providers:[...]}
 *   POST /api/generate              202 {jobId}
 *   GET  /api/jobs/:id
 *   GET  /api/jobs/:id/images/:index
 *   POST /api/jobs/:id/cancel
 *   GET  /api/session/spend
 *   POST /api/session/spend         {limitCny}
 *   POST /api/gallery/sync           {jobId,index,thumbs:{md,sm}}
 *   GET  /api/gallery/synced
 *
 * All errors use {error:{code,message}}.
 */
import { randomInt } from 'node:crypto';
import {
  LIMITS, apiKeyFor, estimateCost, keyPresent, resolveProviderModel,
} from './config.mjs';
import {
  apiLimiter, getSpend, jobLimiter, setSpendLimit,
} from './limits.mjs';
import {
  cancelJob, enqueueJob, getJob, getJobImageMeta,
} from './jobs.mjs';
import {
  getProviderConfigPayload, listProvidersPayload, reloadProvidersPayload,
  saveProviderConfigPayload, testProvider,
} from './providers.mjs';
import { getLocalPrompts, saveLocalPrompt } from './local-prompts.mjs';
import {
  GALLERY_SYNC_BODY_BYTES, getSyncedWorks, syncGalleryWork,
} from './gallery.mjs';
import {
  ApiError, imageDownloadDisposition, json, readJsonBody, sendError,
} from './util.mjs';

function clientIp(req) {
  return String(req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

function requireMethod(req, allowed) {
  if (!allowed.includes(req.method)) {
    throw new ApiError(
      'BAD_REQUEST',
      `方法不允许；该接口只接受 ${allowed.join(' / ')}`,
      405,
      { Allow: allowed.join(', ') },
    );
  }
}

function requiredString(value, label, maxLength) {
  if (typeof value !== 'string') {
    throw new ApiError('BAD_REQUEST', `${label} 必须是字符串`, 400);
  }
  const text = value.trim();
  if (!text) throw new ApiError('BAD_REQUEST', `${label} 不能为空`, 400);
  if (text.length > maxLength) {
    throw new ApiError('BAD_REQUEST', `${label} 不能超过 ${maxLength} 个字符`, 400);
  }
  return text;
}

function integerInRange(value, label, min, max) {
  const n = typeof value === 'string' && /^[0-9]+$/.test(value.trim())
    ? Number(value.trim())
    : value;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ApiError('BAD_REQUEST', `${label} 必须是 ${min}–${max} 的整数`, 400);
  }
  return n;
}

async function handleGenerate(req, res, ip) {
  const body = await readJsonBody(req, LIMITS.bodyBytes);
  const providerId = requiredString(body.providerId, 'providerId', 64);
  const modelId = requiredString(body.modelId, 'modelId', 120);
  const { provider, model } = resolveProviderModel(providerId, modelId);

  const prompt = requiredString(body.prompt, 'prompt', LIMITS.maxPromptChars);
  let negative = null;
  if (model.supportsNegative && body.negative !== undefined && body.negative !== null && body.negative !== '') {
    negative = requiredString(body.negative, 'negative', LIMITS.maxNegativeChars);
  }
  const width = integerInRange(body.width, 'width', LIMITS.minSide, LIMITS.maxSide);
  const height = integerInRange(body.height, 'height', LIMITS.minSide, LIMITS.maxSide);
  const count = body.count === undefined
    ? 1
    : integerInRange(body.count, 'count', 1, LIMITS.maxImages);

  if (model.sizes.length && !model.sizes.some((s) => s.width === width && s.height === height)) {
    const examples = model.sizes.slice(0, 4)
      .map((s) => `${s.width}×${s.height}`)
      .join('、');
    throw new ApiError(
      'BAD_REQUEST',
      `${model.label} 不支持 ${width}×${height}；可用尺寸如 ${examples} 等，请从模型尺寸列表中选择。`,
      400,
    );
  }

  // Seed is intentionally not accepted from the client anymore. When the
  // model supports it, generate a fresh random base seed server-side; the
  // adapters derive seed+index for multi-image requests. Ark (supportsSeed
  // false) gets no seed at all.
  const seed = model.supportsSeed ? randomInt(0, 2147483648) : null;

  // No watermark request parameter or model capability bit: the Ark adapter
  // forces watermark:false and custom OpenAI providers omit it.

  // Parameter validation intentionally precedes key/rate checks so every
  // malformed field is reported as BAD_REQUEST with its field name.
  if (!keyPresent(provider)) {
    throw new ApiError(
      'KEY_MISSING',
      `未检测到环境变量 ${provider.envVar}；请先设置该变量并重启服务进程。`,
      400,
    );
  }

  const rate = jobLimiter.take(ip);
  if (!rate.ok) {
    throw new ApiError(
      'RATE_LIMITED',
      `生成请求过于频繁，请 ${rate.retryAfterSec} 秒后再试。`,
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const params = {
    prompt,
    negative: model.supportsNegative ? negative : null,
    width,
    height,
    count,
    seed: model.supportsSeed ? seed : null,
  };
  const estimatedCost = estimateCost(provider, model, width, height, count);
  const apiKey = apiKeyFor(provider);
  const jobId = enqueueJob({
    provider,
    model,
    params,
    estimatedCost,
    apiKey,
  });
  json(res, 202, { jobId }, { Location: `/api/jobs/${jobId}` });
}

async function route(req, res, path, ip) {
  if (path === '/api/providers') {
    requireMethod(req, ['GET']);
    json(res, 200, listProvidersPayload());
    return;
  }
  if (path === '/api/providers/reload') {
    requireMethod(req, ['POST']);
    json(res, 200, reloadProvidersPayload());
    return;
  }
  if (path === '/api/providers/test') {
    requireMethod(req, ['POST']);
    const body = await readJsonBody(req, LIMITS.bodyBytes);
    const providerId = requiredString(body.providerId, 'providerId', 64);
    json(res, 200, await testProvider(providerId));
    return;
  }
  if (path === '/api/providers/config') {
    if (req.method === 'GET') {
      json(res, 200, getProviderConfigPayload());
      return;
    }
    requireMethod(req, ['POST']);
    const body = await readJsonBody(req, LIMITS.bodyBytes);
    json(res, 200, saveProviderConfigPayload(body));
    return;
  }
  if (path === '/api/prompts/local') {
    if (req.method === 'GET') {
      json(res, 200, getLocalPrompts());
      return;
    }
    requireMethod(req, ['POST']);
    const body = await readJsonBody(req, LIMITS.bodyBytes);
    json(res, 200, saveLocalPrompt(body.id, body.text));
    return;
  }
  if (path === '/api/generate') {
    requireMethod(req, ['POST']);
    await handleGenerate(req, res, ip);
    return;
  }
  if (path === '/api/gallery/sync') {
    requireMethod(req, ['POST']);
    const body = await readJsonBody(req, GALLERY_SYNC_BODY_BYTES);
    json(res, 200, await syncGalleryWork(body));
    return;
  }
  if (path === '/api/gallery/synced') {
    requireMethod(req, ['GET']);
    json(res, 200, getSyncedWorks());
    return;
  }
  if (path === '/api/session/spend') {
    if (req.method === 'GET') {
      json(res, 200, getSpend());
      return;
    }
    requireMethod(req, ['POST']);
    const body = await readJsonBody(req, LIMITS.bodyBytes);
    if (body.limitCny === undefined || body.limitCny === null) {
      throw new ApiError('BAD_REQUEST', '缺少 limitCny', 400);
    }
    json(res, 200, setSpendLimit(body.limitCny));
    return;
  }

  const imageMatch = /^\/api\/jobs\/([^/]+)\/images\/(\d+)$/.exec(path);
  if (imageMatch) {
    requireMethod(req, ['GET', 'HEAD']);
    const imageMeta = getJobImageMeta(imageMatch[1], Number(imageMatch[2]));
    if (!imageMeta) throw new ApiError('BAD_REQUEST', '图片不存在或任务已过期', 404);
    const { image } = imageMeta;
    res.writeHead(200, {
      'Content-Type': image.mime,
      'Content-Length': image.buffer.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': imageDownloadDisposition(
        imageMeta.providerId,
        imageMeta.modelId,
        imageMeta.index,
        image.mime,
      ),
    });
    if (req.method === 'HEAD') res.end();
    else res.end(image.buffer);
    return;
  }

  const cancelMatch = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(path);
  if (cancelMatch) {
    requireMethod(req, ['POST']);
    cancelJob(cancelMatch[1]);
    json(res, 200, { ok: true });
    return;
  }

  const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(path);
  if (jobMatch) {
    requireMethod(req, ['GET']);
    const job = getJob(jobMatch[1]);
    if (!job) throw new ApiError('BAD_REQUEST', '任务不存在或已过期', 404);
    json(res, 200, job);
    return;
  }

  throw new ApiError('BAD_REQUEST', '接口不存在', 404);
}

/**
 * Returns true when the request belongs to /api/* (the caller must not fall
 * through to the static file server). Never throws: errors become JSON.
 */
export async function handleApi(req, res) {
  let path;
  try {
    path = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  } catch {
    json(res, 400, { error: { code: 'BAD_REQUEST', message: '请求地址不合法' } });
    return true;
  }
  if (path !== '/api' && !path.startsWith('/api/')) return false;

  try {
    const ip = clientIp(req);
    const limit = apiLimiter.take(ip);
    if (!limit.ok) {
      throw new ApiError(
        'RATE_LIMITED',
        `请求过于频繁，请 ${limit.retryAfterSec} 秒后再试。`,
        429,
        { 'Retry-After': String(limit.retryAfterSec) },
      );
    }
    await route(req, res, path, ip);
  } catch (err) {
    if (!(err instanceof ApiError)) {
      // Deliberately no error message/stack: it could contain upstream text.
      console.error('[api] unexpected server error');
    }
    sendError(res, err);
  }
  return true;
}