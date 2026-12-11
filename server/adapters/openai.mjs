/**
 * OpenAI Images adapter (protocol: "openai-images"), used by both the built-in
 * OpenAI GPT Image provider and custom OpenAI-compatible gateways.
 *
 * Verified against https://developers.openai.com/api/docs/guides/image-generation
 * on 2026-12-10:
 *   POST {baseUrl}/images/generations
 *   Authorization: Bearer $ENV_VAR
 *   GPT Image models (gpt-image-*):
 *     {model, prompt, n:1, size:"<w>x<h>", output_format:"png"}
 *     Always returns data[].b64_json; legacy `response_format` is NOT supported.
 *   Other OpenAI-compatible gateways:
 *     {model, prompt, n:1, size:"<w>x<h>", response_format:"b64_json"}
 *
 * Optional negative_prompt / seed fields are only sent when the model declares
 * support for them. `count` runs as independent n=1 requests so the server owns
 * each image's bytes.
 */
import { LIMITS, unitPriceForSize } from '../config.mjs';
import {
  ApiError, decodeBase64, fetchBuffer, fetchJson, imageDimensions, joinUrl,
  mapLimit, parseDataUrl, redact, roundCny, seedForIndex, sleep, sniffImageMime,
} from '../util.mjs';

const REQUEST_CONCURRENCY = 4;

function providerName(provider) {
  return provider?.label || 'OpenAI';
}

function mapOpenAiError(status, payload, provider, apiKey) {
  const name = providerName(provider);
  const raw = payload?.error && typeof payload.error === 'object' ? payload.error : (payload || {});
  const rawCode = String(raw?.code || raw?.type || '');
  const rawMessage = String(raw?.message || '');
  const haystack = `${rawCode} ${rawMessage}`.toLowerCase();
  const detail = redact(rawMessage || rawCode || `HTTP ${status}`, [apiKey, provider.envVar]);

  if (/quota|balance|billing|insufficient|欠费|余额|额度/.test(haystack)) {
    return new ApiError('QUOTA_EXCEEDED', `${name} 额度不足，请检查账户余额或套餐。`, 402);
  }
  if (status === 401 || status === 403
    || /invalid.?api.?key|unauthor|authenticat|accessdenied|鉴权/.test(haystack)) {
    return new ApiError('AUTH_FAILED', `${name} 鉴权失败，请检查环境变量 ${provider.envVar}。`, 401);
  }
  if (status === 429 || /rate.?limit|throttl|too.?many.?request/.test(haystack)) {
    return new ApiError('RATE_LIMITED', `${name} 请求过于频繁，请稍后再试。`, 429);
  }
  if (/moderation|safety|sensitive|policy|blocked|unsafe|审核|违规/.test(haystack)) {
    return new ApiError('CONTENT_BLOCKED', `提示词或生成结果被 ${name} 内容审核拦截，请修改后重试。`, 422);
  }
  if (/timeout|timed.?out|超时/.test(haystack)) {
    return new ApiError('TIMEOUT', `${name} 生成超时，请稍后重试。`, 504);
  }
  if (status === 400 || status === 404 || status === 422
    || /invalid|bad.?request|not.?found/.test(haystack)) {
    return new ApiError('BAD_REQUEST', `${name} 拒绝了本次参数：${detail}`, 400);
  }
  return new ApiError('PROVIDER_ERROR', `${name} 返回错误：${detail}`, 502);
}

function mergeUsage(usages) {
  const merged = {};
  for (const usage of usages) {
    if (!usage || typeof usage !== 'object') continue;
    for (const [key, value] of Object.entries(usage)) {
      if (typeof value === 'number') merged[key] = (merged[key] || 0) + value;
      else if (merged[key] === undefined) merged[key] = value;
    }
  }
  return Object.keys(merged).length ? merged : null;
}

async function postGeneration(endpoint, body, ctx, provider) {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const headers = {
    Authorization: `Bearer ${ctx.apiKey}`,
    Accept: 'application/json',
  };
  if (!isFormData) headers['Content-Type'] = 'application/json';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetchJson(endpoint, {
      method: 'POST',
      headers,
      body,
      timeoutMs: ctx.requestTimeoutMs,
      signal: ctx.signal,
      maxBytes: 48 * 1024 * 1024,
    });
    if (response.status === 429 && attempt === 0) {
      const retryAfter = Math.min(3, Number(response.headers.get('retry-after')) || 1);
      await sleep(Math.max(300, retryAfter * 1000), ctx.signal);
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw mapOpenAiError(response.status, response.json, provider, ctx.apiKey);
    }
    if (response.json?.error) {
      throw mapOpenAiError(response.status, response.json, provider, ctx.apiKey);
    }
    return response.json || {};
  }
  throw new ApiError('RATE_LIMITED', `${providerName(provider)} 持续限流，请稍后再试。`, 429);
}

function defaultGptImageQuality(modelId) {
  // gpt-image-2.5+ / 2.6+ support "max"; earlier gpt-image-2 / 1* cap at "high".
  return /^gpt-image-(?:2\.[5-9]|[3-9])/i.test(modelId) ? 'max' : 'high';
}

function extForMime(mime) {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  return 'png';
}

export async function generateOpenAi({ provider, model, params, ctx }) {
  const {
    prompt, negative, width, height, count, seed,
  } = params;
  const refImages = Array.isArray(params.images) ? params.images : [];
  const hasRefs = refImages.length > 0;
  const endpoint = joinUrl(provider.baseUrl, hasRefs ? '/images/edits' : '/images/generations');
  const isGptImage = /^gpt-image-/i.test(model.id);
  const quality = isGptImage ? (params.quality || defaultGptImageQuality(model.id)) : null;
  const name = providerName(provider);
  const indices = Array.from({ length: count }, (_, i) => i);
  let completed = 0;

  const batches = await mapLimit(indices, REQUEST_CONCURRENCY, async (_item, index) => {
    ctx.throwIfCancelled();
    const callSeed = seedForIndex(seed, index);
    let body;
    if (hasRefs) {
      const form = new FormData();
      form.append('model', model.id);
      form.append('prompt', prompt);
      form.append('n', '1');
      form.append('size', `${width}x${height}`);
      if (isGptImage) {
        form.append('output_format', 'png');
        form.append('quality', quality);
        form.append('moderation', 'low');
      } else {
        form.append('response_format', 'b64_json');
      }
      if (model.supportsNegative && negative) form.append('negative_prompt', negative);
      if (model.supportsSeed && callSeed !== null) form.append('seed', String(callSeed));
      const field = isGptImage ? 'image[]' : 'image';
      refImages.forEach((ref, refIndex) => {
        const mime = ref.mime || 'image/png';
        form.append(field, new Blob([ref.buffer], { type: mime }), `ref-${refIndex + 1}.${extForMime(mime)}`);
      });
      body = form;
    } else {
      body = {
        model: model.id,
        prompt,
        n: 1,
        size: `${width}x${height}`,
      };
      if (isGptImage) {
        // GPT Image models always return b64_json and reject legacy response_format.
        body.output_format = 'png';
        body.quality = quality;
        body.moderation = 'low';
      } else {
        body.response_format = 'b64_json';
      }
      if (model.supportsNegative && negative) body.negative_prompt = negative;
      if (model.supportsSeed && callSeed !== null) body.seed = callSeed;
    }
    // Custom OpenAI-compatible gateways are not guaranteed to support the
    // Ark `watermark` extension, so never send it here.

    const json = await postGeneration(endpoint, body, ctx, provider);
    const data = Array.isArray(json.data) ? json.data : [];
    if (!data.length) {
      throw new ApiError('PROVIDER_ERROR', `${name} 没有返回图片数据。`, 502);
    }
    const images = [];
    for (const item of data) {
      let buffer = null;
      let mime = null;
      if (typeof item?.b64_json === 'string' && item.b64_json) {
        const dataUrl = parseDataUrl(item.b64_json);
        if (dataUrl) {
          buffer = dataUrl.buffer;
          mime = dataUrl.mime;
        } else {
          buffer = decodeBase64(item.b64_json);
          mime = 'image/png';
        }
      } else if (typeof item?.url === 'string' && item.url) {
        const downloaded = await fetchBuffer(item.url, {
          timeoutMs: LIMITS.imageDownloadTimeoutMs,
          signal: ctx.signal,
        });
        buffer = downloaded.buffer;
        mime = downloaded.contentType || null;
      } else if (typeof item?.image === 'string' && item.image) {
        const dataUrl = parseDataUrl(item.image);
        if (dataUrl) {
          buffer = dataUrl.buffer;
          mime = dataUrl.mime;
        }
      }
      if (!buffer) continue;
      mime = sniffImageMime(buffer) || mime || 'image/png';
      const size = imageDimensions(buffer) || { width, height };
      images.push({ buffer, mime, width: size.width, height: size.height });
    }
    if (!images.length) {
      throw new ApiError('PROVIDER_ERROR', `${name} 返回的图片无法解析。`, 502);
    }
    completed += 1;
    ctx.setProgress(0.15 + (0.7 * completed) / count);
    return { images, usage: json.usage || null };
  });

  const images = batches.flatMap((batch) => batch.images).slice(0, count);
  const unit = unitPriceForSize(provider, model, { width, height });
  return {
    images,
    usage: mergeUsage(batches.map((batch) => batch.usage)),
    costCny: unit === null || unit === undefined ? null : roundCny(unit * images.length),
  };
}