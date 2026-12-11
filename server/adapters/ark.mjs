/**
 * Volcengine Ark (火山方舟) image adapter — pay-as-you-go.
 *
 * Sources verified on 2026-12-04:
 *   https://ark.volcengine.com/region:cn-beijing/docs/image-generation-api
 *   https://ark.volcengine.com/region:cn-beijing/docs/model-list
 *   https://ark.volcengine.com/region:cn-beijing/docs/model-pricing
 *
 * Endpoint: POST https://ark.cn-beijing.volces.com/api/v3/images/generations
 * Auth:     Authorization: Bearer $ARK_API_KEY
 * Body:     model, prompt, size ("<w>x<h>" or 1K/1.5K/2K/4K), response_format
 *           ("url" | "b64_json"), watermark, output_format ("png" | "jpeg").
 * Response: data[].b64_json | data[].url, data[].size, data[].output_format,
 *           usage.generated_images / output_tokens / total_tokens.
 *
 * Important verified limits of this API: it has no negative_prompt field and no
 * seed field. The app therefore marks those model capabilities false and never
 * sends them upstream. Models 5.5 / 5.0 pro / 5.0 flash generate one image per
 * request; count > 1 is implemented as independent requests. Seeding and
 * negative prompts are intentionally not invented.
 *
 * Model IDs (verified):
 *   doubao-seedream-5-5-261028
 *   doubao-seedream-5-0-pro-260628
 *   doubao-seedream-5-0-flash-260915
 *   doubao-seedream-4-0-260415
 *
 * Pricing (CNY per successful output image, verified 2026-12-03):
 *   5.5      P<=2.61M 0.13 | <=4.63M 0.23 | <=8.30M 0.52
 *   5.0 pro  P<=2.61M 0.30 | >2.61M 0.60
 *   5.0 flash 0.12 ;  4.0 0.20.  Failed/blocked images are not billed.
 */
import { LIMITS, unitPriceForSize } from '../config.mjs';
import {
  ApiError, decodeBase64, fetchBuffer, fetchJson, imageDimensions, joinUrl,
  mapLimit, parseDataUrl, redact, roundCny, sleep, sniffImageMime,
} from '../util.mjs';

// One job's images run in parallel: the UI caps count at 4, so 6 keeps every
// image of a single job in flight without an artificial second batch.
const REQUEST_CONCURRENCY = 6;

function headersFor(apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

function mapArkError(status, payload, provider, apiKey) {
  const raw = payload?.error && typeof payload.error === 'object' ? payload.error : payload;
  const rawCode = String(raw?.code || '');
  const rawMessage = String(raw?.message || '');
  const haystack = `${rawCode} ${rawMessage}`.toLowerCase();
  const detail = redact(rawMessage || rawCode || `HTTP ${status}`, [apiKey, provider.envVar]);

  if (/quota|balance|arrear|insufficient|欠费|余额|额度/.test(haystack)) {
    return new ApiError('QUOTA_EXCEEDED', '火山方舟账户额度不足，请检查余额或计费套餐。', 402);
  }
  if (status === 401 || status === 403
    || /authenticat|unauthor|invalid.?api.?key|access.?denied|鉴权/.test(haystack)) {
    return new ApiError('AUTH_FAILED', `火山方舟鉴权失败，请检查环境变量 ${provider.envVar} 是否正确。`, 401);
  }
  if (status === 429 || /rate.?limit|throttl|too.?many.?request/.test(haystack)) {
    return new ApiError('RATE_LIMITED', '火山方舟请求过于频繁，请稍后再试。', 429);
  }
  if (/sensitive|risk|policy|moderation|blocked|unsafe|审核|违规/.test(haystack)) {
    return new ApiError('CONTENT_BLOCKED', '提示词或生成结果被火山方舟内容审核拦截，请修改后重试。', 422);
  }
  if (/timeout|timed.?out|超时/.test(haystack)) {
    return new ApiError('TIMEOUT', '火山方舟生成超时，请稍后重试。', 504);
  }
  if (status === 400 || status === 404 || status === 422
    || /invalid.?parameter|bad.?request|not.?found/.test(haystack)) {
    return new ApiError('BAD_REQUEST', `火山方舟拒绝了本次参数：${detail}`, 400);
  }
  return new ApiError('PROVIDER_ERROR', `火山方舟返回错误：${detail}`, 502);
}

async function postGeneration(url, body, ctx, provider) {
  let lastRetryAfter = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetchJson(url, {
      method: 'POST',
      headers: headersFor(ctx.apiKey),
      body,
      timeoutMs: ctx.requestTimeoutMs,
      signal: ctx.signal,
      maxBytes: 48 * 1024 * 1024,
    });
    if (response.status === 429 && attempt === 0) {
      // A 429 means the request was not accepted, so retrying cannot double-bill.
      lastRetryAfter = Math.min(3, Number(response.headers.get('retry-after')) || 1);
      await sleep(Math.max(300, lastRetryAfter * 1000), ctx.signal);
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw mapArkError(response.status, response.json, provider, ctx.apiKey);
    }
    if (response.json?.error) {
      throw mapArkError(response.status, response.json, provider, ctx.apiKey);
    }
    return response.json || {};
  }
  throw new ApiError('RATE_LIMITED', '火山方舟持续限流，请稍后再试。', 429);
}

function mergeUsage(usages) {
  const merged = {};
  for (const usage of usages) {
    if (!usage || typeof usage !== 'object') continue;
    for (const [key, value] of Object.entries(usage)) {
      if (typeof value === 'number') {
        merged[key] = (merged[key] || 0) + value;
      } else if (merged[key] === undefined) {
        merged[key] = value;
      }
    }
  }
  return Object.keys(merged).length ? merged : null;
}

export async function generateArk({ provider, model, params, ctx }) {
  const {
    prompt, width, height, count,
  } = params;
  const refImages = Array.isArray(params.images) ? params.images : [];
  const refDataUrls = refImages.map(
    (ref) => `data:${String(ref.mime || 'image/png').toLowerCase()};base64,${ref.buffer.toString('base64')}`,
  );
  const endpoint = joinUrl(provider.baseUrl, '/images/generations');
  const indices = Array.from({ length: count }, (_, i) => i);
  let completed = 0;

  const batches = await mapLimit(indices, REQUEST_CONCURRENCY, async () => {
    ctx.throwIfCancelled();
    const body = {
      model: model.id,
      prompt,
      // Pixel form is accepted by every Seedream generation model.
      size: `${width}x${height}`,
      response_format: 'b64_json',
      // Owner decision: never emit a watermark. Ark defaults to true, so this
      // must be sent explicitly; no request path can set watermark:true.
      watermark: false,
    };
    if (refDataUrls.length === 1) body.image = refDataUrls[0];
    else if (refDataUrls.length > 1) body.image = refDataUrls;
    // output_format is documented for 5.5 / 5.0 pro / 5.0 flash only.
    if (!/^doubao-seedream-4-0-/.test(model.id)) body.output_format = 'png';
    const json = await postGeneration(endpoint, body, ctx, provider);
    const data = Array.isArray(json.data) ? json.data : [];
    if (!data.length) {
      throw new ApiError('PROVIDER_ERROR', '火山方舟没有返回图片数据。', 502);
    }
    const images = [];
    for (const item of data) {
      if (item?.error) {
        throw mapArkError(200, { error: item.error }, provider, ctx.apiKey);
      }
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
      throw new ApiError('PROVIDER_ERROR', '火山方舟返回的图片无法解析。', 502);
    }
    completed += 1;
    ctx.setProgress(0.15 + (0.7 * completed) / count);
    return { images, usage: json.usage || null };
  });

  const images = batches.flatMap((batch) => batch.images).slice(0, count);
  if (!images.length) {
    throw new ApiError('PROVIDER_ERROR', '火山方舟没有生成任何图片。', 502);
  }
  const unit = unitPriceForSize(provider, model, { width, height });
  return {
    images,
    usage: mergeUsage(batches.map((batch) => batch.usage)),
    costCny: unit === null || unit === undefined ? null : roundCny(unit * images.length),
  };
}