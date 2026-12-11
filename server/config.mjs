/**
 * Provider registry + providers.local.json (non-secret configuration only).
 *
 * Frozen contract: GET /api/providers exposes {id,label,billing,envVar,
 * keyPresent,protocol,baseUrl,editable,models,spend}. API keys never enter this
 * module: only the *name* of the environment variable is stored here.
 *
 * Verified upstream facts and dates live in the adapter headers under
 * server/adapters/*.mjs. This file only encodes the model/size catalogue.
 */
import {
  existsSync, readFileSync, renameSync, writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, roundCny } from './util.mjs';

export const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const CONFIG_PATH = join(PROJECT_ROOT, 'providers.local.json');

export const LIMITS = {
  bodyBytes: 256 * 1024,
  generateBodyBytes: 32 * 1024 * 1024,
  maxRefImages: 4,
  maxRefImageBytes: 10 * 1024 * 1024,
  // Request cap only; some upstream models apply stricter limits/truncation.
  maxPromptChars: 8000,
  maxNegativeChars: 1000,
  maxImages: 4,
  minSide: 256,
  maxSide: 8192,
  requestTimeoutMs: 240000,
  imageDownloadTimeoutMs: 30000,
  jobTimeoutMs: 5 * 60 * 1000,
  pollStartMs: 1500,
  pollMaxMs: 4000,
  testTimeoutMs: 15000,
  maxConcurrentJobs: 6,
  maxQueuedJobs: 20,
  rateJobMax: 6,
  rateJobWindowMs: 60 * 1000,
  rateApiMax: 600,
  rateApiWindowMs: 60 * 1000,
  jobTtlMs: 30 * 60 * 1000,
  maxJobs: 80,
  maxImageBytes: 256 * 1024 * 1024,
  defaultSpendLimitCny: 200,
};

export const PROTOCOLS = ['ark-images', 'openai-images'];
export const BILLINGS = ['metered', 'custom'];
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const SECRET_FIELD_RE = /^(api[-_]?key|key|keys|secret|secrets|secret[-_]?key|access[-_]?key|token|tokens|access[-_]?token|auth[-_]?token|authorization|password|credential|bearer)$/i;
const SECRET_VALUE_RE = /^(sk-[A-Za-z0-9._-]{8,}|ark-[A-Za-z0-9._-]{16,}|ak-[A-Za-z0-9._-]{16,}|Bearer\s+\S+)$/;

// ---------------------------------------------------------------------------
// Size catalogue. Ark numbers are copied from the official size tables.
// ---------------------------------------------------------------------------

const ARK_50_SIZES = {
  '1K': [['1:1', 1024, 1024], ['4:3', 1152, 864], ['3:4', 864, 1152], ['16:9', 1424, 800], ['9:16', 800, 1424]],
  '1.5K': [['1:1', 1536, 1536], ['4:3', 1792, 1344], ['3:4', 1344, 1792], ['16:9', 2048, 1152], ['9:16', 1152, 2048]],
  '2K': [['1:1', 2048, 2048], ['4:3', 2368, 1776], ['3:4', 1776, 2368], ['16:9', 2816, 1584], ['9:16', 1584, 2816]],
};

const ARK_40_SIZES = {
  '1K': [['1:1', 1024, 1024], ['4:3', 1152, 864], ['3:4', 864, 1152], ['16:9', 1280, 720], ['9:16', 720, 1280]],
  '2K': [['1:1', 2048, 2048], ['4:3', 2304, 1728], ['3:4', 1728, 2304], ['16:9', 2848, 1600], ['9:16', 1600, 2848]],
  '4K': [['1:1', 4096, 4096], ['4:3', 4704, 3520], ['3:4', 3520, 4704], ['16:9', 5504, 3040], ['9:16', 3040, 5504]],
};

// OpenAI GPT Image 2 / 2.5 / 2.6 sizing rules (verified 2026-12-10):
// both sides divisible by 16, ratio within 1:3..3:1, total pixels 655,360..8,294,400,
// max edge 3,840. Standard presets (1024x1024, 1024x1536, 1536x1024) + arbitrary 16px multiples.
const OPENAI_GPT_IMAGE_SIZES = {
  '1K': [
    ['9:16', 864, 1536],
    ['2:3', 1024, 1536],
    ['3:4', 864, 1152],
    ['1:1', 1024, 1024],
    ['4:3', 1152, 864],
    ['3:2', 1536, 1024],
    ['16:9', 1536, 864],
  ],
  '1.5K': [
    ['9:16', 1152, 2048],
    ['2:3', 1280, 1920],
    ['3:4', 1344, 1792],
    ['1:1', 1536, 1536],
    ['4:3', 1792, 1344],
    ['3:2', 1920, 1280],
    ['16:9', 2048, 1152],
  ],
  '2K': [
    ['9:16', 1440, 2560],
    ['2:3', 1536, 2304],
    ['3:4', 1728, 2304],
    ['1:1', 2048, 2048],
    ['4:3', 2304, 1728],
    ['3:2', 2304, 1536],
    ['16:9', 2560, 1440],
  ],
  '4K': [
    ['9:16', 2160, 3840],
    ['2:3', 2304, 3456],
    ['3:4', 2400, 3200],
    ['1:1', 2880, 2880],
    ['4:3', 3200, 2400],
    ['3:2', 3456, 2304],
    ['16:9', 3840, 2160],
  ],
};

function sizes(table) {
  const out = [];
  for (const [tier, rows] of Object.entries(table)) {
    for (const [ratio, width, height] of rows) out.push({ ratio, tier, width, height });
  }
  return out;
}

// Mirrors the client's compact custom-provider fallback. A custom model that
// omits `sizes` is accepted and gets these five 1K cells instead of accepting
// arbitrary dimensions (or silently failing later).
const FALLBACK_1K_SIZES = sizes({
  '1K': [
    ['1:1', 1024, 1024],
    ['4:3', 1152, 864],
    ['3:4', 864, 1152],
    ['16:9', 1360, 765],
    ['9:16', 765, 1360],
  ],
});

function model(id, label, sizesList, {
  async = false,
  supportsNegative = false,
  supportsSeed = false,
  unitPriceCny = null,
  qualities = [],
  defaultQuality = null,
} = {}) {
  return {
    id, label, async, supportsNegative, supportsSeed,
    sizes: sizesList, unitPriceCny, qualities, defaultQuality,
  };
}

const GPT_IMAGE_25_QUALITIES = ['max', 'xhigh', 'high', 'medium', 'low', 'auto'];
const GPT_IMAGE_20_QUALITIES = ['high', 'medium', 'low', 'auto'];

// Unit prices are the default (2K) reference published by Ark on 2026-12-03.
// GET /api/providers also exposes sizes[].unitPriceCny derived by
// unitPriceForSize(); estimateCost() and every adapter use that same function.
// The job's actual costCny is recalculated from the generated pixel count.
function builtinProviders() {
  return [
    // Owner decision (2026-12-04): no watermark toggle anywhere. The built-in
    // Ark provider forces watermark:false in its adapter; providers[].models no
    // longer expose a watermark capability bit. Ark defaults true, hence the
    // explicit false.
    {
      id: 'ark',
      label: '火山方舟',
      billing: 'metered',
      envVar: 'ARK_API_KEY',
      protocol: 'ark-images',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      editable: false,
      models: [
        model('doubao-seedream-5-0-pro-260628', 'SEEDREAM 5.0 PRO', sizes(ARK_50_SIZES), {
          unitPriceCny: 0.60,
        }),
        model('doubao-seedream-5-0-flash-260915', 'SEEDREAM 5.0 FLASH', sizes(ARK_50_SIZES), {
          unitPriceCny: 0.12,
        }),
        model('doubao-seedream-5-5-261028', 'SEEDREAM 5.5', sizes(ARK_50_SIZES), {
          unitPriceCny: 0.23,
        }),
        model('doubao-seedream-4-0-260415', 'SEEDREAM 4.0', sizes(ARK_40_SIZES), {
          unitPriceCny: 0.20,
        }),
      ],
    },
    {
      id: 'openai',
      label: 'OpenAI',
      billing: 'metered',
      envVar: 'OPEN_AI_API_KEY',
      protocol: 'openai-images',
      baseUrl: 'https://api.openai.com/v1',
      editable: false,
      models: [
        model('gpt-image-2.6-sunburst', 'GPT IMAGE 2.6 SUNBURST', sizes(OPENAI_GPT_IMAGE_SIZES), {
          qualities: GPT_IMAGE_25_QUALITIES,
          defaultQuality: 'max',
        }),
        model('gpt-image-2.6-flare', 'GPT IMAGE 2.6 FLARE', sizes(OPENAI_GPT_IMAGE_SIZES), {
          qualities: GPT_IMAGE_25_QUALITIES,
          defaultQuality: 'max',
        }),
        model('gpt-image-2.5-sunburst', 'GPT IMAGE 2.5 SUNBURST', sizes(OPENAI_GPT_IMAGE_SIZES), {
          qualities: GPT_IMAGE_25_QUALITIES,
          defaultQuality: 'max',
        }),
        model('gpt-image-2.5-flare', 'GPT IMAGE 2.5 FLARE', sizes(OPENAI_GPT_IMAGE_SIZES), {
          qualities: GPT_IMAGE_25_QUALITIES,
          defaultQuality: 'max',
        }),
        model('gpt-image-2', 'GPT IMAGE 2', sizes(OPENAI_GPT_IMAGE_SIZES), {
          qualities: GPT_IMAGE_20_QUALITIES,
          defaultQuality: 'high',
        }),
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// Validation / normalisation
// ---------------------------------------------------------------------------

function assertNoSecretFields(value, path = 'provider') {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoSecretFields(item, `${path}[${i}]`));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_FIELD_RE.test(key)) {
      throw new ApiError('BAD_REQUEST', `${path} 不能包含密钥字段 “${key}”；密钥只能放在环境变量中`, 400);
    }
    if (typeof child === 'string' && SECRET_VALUE_RE.test(child.trim())) {
      throw new ApiError('BAD_REQUEST', `${path}.${key} 看起来像密钥；配置文件只允许非密钥字段`, 400);
    }
    assertNoSecretFields(child, `${path}.${key}`);
  }
}

function asBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeBaseUrl(value) {
  let text = String(value || '').trim().replace(/\/+$/, '');
  if (!text) throw new ApiError('BAD_REQUEST', 'baseUrl 不能为空', 400);
  let parsed;
  try { parsed = new URL(text); } catch {
    throw new ApiError('BAD_REQUEST', 'baseUrl 必须是合法的 http(s) 地址', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ApiError('BAD_REQUEST', 'baseUrl 只支持 http/https', 400);
  }
  if (parsed.username || parsed.password) {
    throw new ApiError('BAD_REQUEST', 'baseUrl 不能包含账号或密钥', 400);
  }
  if (parsed.search || parsed.hash) {
    throw new ApiError('BAD_REQUEST', 'baseUrl 不能包含查询参数或锚点', 400);
  }
  return text;
}

function normalizeSize(raw, strict, context = '模型尺寸项') {
  const ratio = String(raw?.ratio || '').trim();
  const tier = String(raw?.tier || '').trim();
  const width = Number(raw?.width);
  const height = Number(raw?.height);
  if (!/^\d{1,2}:\d{1,2}$/.test(ratio)
    || !tier || tier.length > 8
    || !Number.isInteger(width) || !Number.isInteger(height)
    || width < 64 || height < 64 || width > 16384 || height > 16384) {
    if (strict) {
      throw new ApiError(
        'BAD_REQUEST',
        `${context} 不合法（需要 ratio/tier/width/height，可选 unitPriceCny）`,
        400,
      );
    }
    return null;
  }
  const hasPrice = Object.prototype.hasOwnProperty.call(raw || {}, 'unitPriceCny');
  let unitPriceCny;
  if (hasPrice) {
    if (raw.unitPriceCny === null) {
      unitPriceCny = null;
    } else {
      const rawPrice = raw.unitPriceCny;
      const n = typeof rawPrice === 'number'
        ? rawPrice
        : (typeof rawPrice === 'string' && rawPrice.trim() !== '' ? Number(rawPrice) : NaN);
      if (!Number.isFinite(n) || n < 0 || n > 100000) {
        if (strict) {
          throw new ApiError(
            'BAD_REQUEST',
            `${context} 的 unitPriceCny 必须是 0–100000 的数字或 null`,
            400,
          );
        }
        return null;
      }
      unitPriceCny = roundCny(n);
    }
  }
  return {
    ratio, tier, width, height,
    ...(hasPrice ? { unitPriceCny } : {}),
  };
}

function normalizeModel(raw, strict) {
  const id = String(raw?.id || '').trim();
  if (!id || id.length > 120 || /[\s]/.test(id)) {
    if (strict) throw new ApiError('BAD_REQUEST', '模型 id 不合法', 400);
    return null;
  }
  const sizesRaw = Array.isArray(raw?.sizes) ? raw.sizes : [];
  const sizesList = [];
  sizesRaw.slice(0, 120).forEach((item, index) => {
    const size = normalizeSize(item, strict, `模型 ${id} 的尺寸 #${index + 1}`);
    if (size) sizesList.push(size);
  });
  // Accepted fallback: a model without a usable size list gets the same five
  // 1K cells the client uses for the compact custom-model form.
  const finalSizes = sizesList.length
    ? sizesList
    : FALLBACK_1K_SIZES.map((size) => ({ ...size }));
  const price = raw?.unitPriceCny;
  let unitPriceCny = null;
  if (price !== null && price !== undefined) {
    const n = typeof price === 'number'
      ? price
      : (typeof price === 'string' && price.trim() !== '' ? Number(price) : NaN);
    if (!Number.isFinite(n) || n < 0 || n > 100000) {
      if (strict) throw new ApiError('BAD_REQUEST', `模型 ${id} 的 unitPriceCny 不合法（需要 0–100000 的数字或 null）`, 400);
    } else {
      unitPriceCny = roundCny(n);
    }
  }
  return {
    id,
    label: String(raw?.label || id).trim().slice(0, 80) || id,
    async: asBoolean(raw?.async, false),
    supportsNegative: asBoolean(raw?.supportsNegative, false),
    supportsSeed: asBoolean(raw?.supportsSeed, false),
    sizes: finalSizes,
    unitPriceCny,
  };
}

function normalizeProvider(raw, { strict = false, builtin = false } = {}) {
  try {
    assertNoSecretFields(raw);
    const id = String(raw?.id || '').trim();
    if (!ID_RE.test(id)) {
      throw new ApiError('BAD_REQUEST', 'provider id 必须是 2–32 位小写字母、数字、- 或 _', 400);
    }
    const protocol = String(raw?.protocol || '').trim();
    if (!PROTOCOLS.includes(protocol)) {
      throw new ApiError('BAD_REQUEST', `不支持的 protocol：${protocol || '(空)'}`, 400);
    }
    const billing = String(raw?.billing || 'custom').trim();
    if (!BILLINGS.includes(billing)) {
      throw new ApiError('BAD_REQUEST', `不支持的 billing：${billing}`, 400);
    }
    const envVar = String(raw?.envVar || '').trim();
    if (!ENV_NAME_RE.test(envVar)) {
      throw new ApiError('BAD_REQUEST', 'envVar 必须是合法的环境变量名', 400);
    }
    const modelsRaw = Array.isArray(raw?.models) ? raw.models : [];
    if (modelsRaw.length < 1 || modelsRaw.length > 20) {
      throw new ApiError('BAD_REQUEST', 'providers[].models 需要 1–20 项', 400);
    }
    const models = modelsRaw.map((item) => normalizeModel(item, true));
    let createPath = null;
    if (raw?.createPath !== undefined && raw?.createPath !== null) {
      const candidate = String(raw.createPath).trim();
      if (!/^\/[A-Za-z0-9/_-]+$/.test(candidate)) {
        throw new ApiError('BAD_REQUEST', 'createPath 必须是以 / 开头的安全路径', 400);
      }
      createPath = candidate.replace(/\/{2,}/g, '/');
    }
    return {
      id,
      label: String(raw?.label || id).trim().slice(0, 80) || id,
      billing,
      envVar,
      protocol,
      baseUrl: normalizeBaseUrl(raw?.baseUrl),
      editable: typeof raw?.editable === 'boolean' ? raw.editable : (builtin ? false : true),
      ...(createPath ? { createPath } : {}),
      models,
    };
  } catch (err) {
    if (strict) throw err;
    return null;
  }
}

// ---------------------------------------------------------------------------
// File loading / merging
// ---------------------------------------------------------------------------

let fileEntries = [];
let fileError = null;

export function reloadConfigFile() {
  fileEntries = [];
  fileError = null;
  try {
    if (!existsSync(CONFIG_PATH)) return;
    const text = readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : parsed?.providers;
    if (!Array.isArray(list)) {
      fileError = 'providers.local.json 缺少 providers 数组';
      return;
    }
    for (const raw of list) {
      const entry = normalizeProvider(raw, { strict: false });
      if (entry) fileEntries.push(entry);
      else fileError = 'providers.local.json 中有无效条目，已跳过';
    }
  } catch {
    // Never echo file contents: a misconfigured file may contain a secret.
    fileError = 'providers.local.json 无法解析，已忽略';
  }
}

export function configFileStatus() {
  return { error: fileError };
}

export function mergedProviders() {
  const merged = new Map();
  for (const builtin of builtinProviders()) merged.set(builtin.id, builtin);
  for (const entry of fileEntries) {
    const existing = merged.get(entry.id);
    if (existing) {
      merged.set(entry.id, {
        ...existing,
        label: entry.label,
        billing: entry.billing,
        envVar: entry.envVar,
        protocol: entry.protocol,
        baseUrl: entry.baseUrl,
        ...(entry.createPath ? { createPath: entry.createPath } : {}),
        models: entry.models,
        editable: false,
      });
    } else {
      merged.set(entry.id, entry);
    }
  }
  return [...merged.values()];
}

export function getFileEntries() {
  return fileEntries.map((entry) => ({
    id: entry.id,
    label: entry.label,
    billing: entry.billing,
    envVar: entry.envVar,
    protocol: entry.protocol,
    baseUrl: entry.baseUrl,
    ...(entry.createPath ? { createPath: entry.createPath } : {}),
    editable: entry.editable,
    models: entry.models,
  }));
}

export function saveFileEntries(providersRaw) {
  if (!Array.isArray(providersRaw) || providersRaw.length > 20) {
    throw new ApiError('BAD_REQUEST', 'body.providers 必须是 0–20 项的数组', 400);
  }
  const normalized = [];
  const seen = new Set();
  for (const [index, raw] of providersRaw.entries()) {
    let entry;
    try {
      entry = normalizeProvider(raw, { strict: true });
    } catch (err) {
      if (err instanceof ApiError) {
        throw new ApiError('BAD_REQUEST', `providers[${index}]: ${err.message}`, 400);
      }
      throw err;
    }
    if (seen.has(entry.id)) {
      throw new ApiError('BAD_REQUEST', `providers 中 id 重复：${entry.id}`, 400);
    }
    seen.add(entry.id);
    normalized.push(entry);
  }
  const payload = { providers: normalized };
  const tmp = `${CONFIG_PATH}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, CONFIG_PATH);
  } catch {
    throw new ApiError('BAD_REQUEST', '无法写入 providers.local.json（请检查目录权限）', 500);
  }
  reloadConfigFile();
  return getFileEntries();
}

// ---------------------------------------------------------------------------
// Runtime lookups
// ---------------------------------------------------------------------------

// Load once at import time; POST /reload and POST /config refresh it.
reloadConfigFile();

export function keyPresent(provider) {
  const value = process.env[provider.envVar];
  return typeof value === 'string' && value.trim().length > 0;
}

export function apiKeyFor(provider) {
  const value = process.env[provider.envVar];
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

export function resolveProviderModel(providerId, modelId) {
  const provider = mergedProviders().find((p) => p.id === providerId);
  if (!provider) throw new ApiError('BAD_REQUEST', `未知提供商：${providerId || '(空)'}`, 400);
  const model = provider.models.find((m) => m.id === modelId);
  if (!model) throw new ApiError('BAD_REQUEST', `提供商 ${provider.id} 没有模型：${modelId || '(空)'}`, 400);
  return { provider, model };
}

/** Contract-shaped provider list; keyPresent is a boolean, never the value. */
export function publicProviders() {
  return mergedProviders().map((provider) => ({
    id: provider.id,
    label: provider.label,
    billing: provider.billing,
    envVar: provider.envVar,
    keyPresent: keyPresent(provider),
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    editable: provider.editable,
    models: provider.models.map((m) => ({
      id: m.id,
      label: m.label,
      async: m.async,
      supportsNegative: m.supportsNegative,
      supportsSeed: m.supportsSeed,
      qualities: Array.isArray(m.qualities) ? m.qualities.slice() : [],
      defaultQuality: m.defaultQuality || null,
      sizes: m.sizes.map((s) => ({
        ratio: s.ratio,
        tier: s.tier,
        width: s.width,
        height: s.height,
        unitPriceCny: unitPriceForSize(provider, m, s),
      })),
      unitPriceCny: m.unitPriceCny,
    })),
  }));
}

// ---------------------------------------------------------------------------
// Cost estimation
// ---------------------------------------------------------------------------

const ARK_PRICE_RULES = [
  {
    match: /^doubao-seedream-5-5-/,
    tiers: [[2_610_000, 0.13], [4_630_000, 0.23], [8_300_000, 0.52]],
  },
  {
    match: /^doubao-seedream-5-0-pro-/,
    tiers: [[2_610_000, 0.30], [Infinity, 0.60]],
  },
  { match: /^doubao-seedream-5-0-flash-/, flat: 0.12 },
  { match: /^doubao-seedream-4-0-/, flat: 0.20 },
];

/** Ark publishes per-output-image prices by pixel tier (CNY, 2026-12-03). */
export function arkUnitPrice(modelId, width, height) {
  const rule = ARK_PRICE_RULES.find((item) => item.match.test(modelId));
  if (!rule) return null;
  if (rule.flat !== undefined) return rule.flat;
  const pixels = width * height;
  for (const [limit, price] of rule.tiers) {
    if (pixels <= limit) return price;
  }
  return rule.tiers[rule.tiers.length - 1][1];
}

function sizeForPricing(model, sizeOrDimensions) {
  if (!sizeOrDimensions) return null;
  if (Object.prototype.hasOwnProperty.call(sizeOrDimensions, 'unitPriceCny')) {
    return sizeOrDimensions;
  }
  const width = Number(sizeOrDimensions.width);
  const height = Number(sizeOrDimensions.height);
  const match = model.sizes.find((s) => s.width === width && s.height === height);
  return match || sizeOrDimensions;
}

/**
 * The single source of truth for a tier price. Precedence:
 *   1. explicit sizes[].unitPriceCny (including explicit null = no price)
 *   2. verified Ark pixel-tier rule
 *   3. models[].unitPriceCny as the default reference
 *   4. null (custom provider with no published CNY price)
 * GET /api/providers, POST /api/generate estimates and job costCny all call
 * this with the same size, so the three cannot disagree.
 */
export function unitPriceForSize(provider, model, sizeOrDimensions) {
  const size = sizeForPricing(model, sizeOrDimensions);
  if (!size) return null;
  if (Object.prototype.hasOwnProperty.call(size, 'unitPriceCny')) {
    return size.unitPriceCny === null ? null : roundCny(size.unitPriceCny);
  }
  if (provider?.protocol === 'ark-images') {
    const ark = arkUnitPrice(model.id, size.width, size.height);
    if (ark !== null) return ark;
  }
  if (model.unitPriceCny === null || model.unitPriceCny === undefined) return null;
  return model.unitPriceCny;
}

/**
 * Returns a CNY estimate, or null when the provider has no published CNY price
 * (a custom provider whose catalogue omits one). The estimate is used for
 * the session spend guard and as the job's costCny before/after success.
 */
export function estimateCost(provider, model, width, height, count) {
  const unit = unitPriceForSize(provider, model, { width, height });
  if (unit === null || unit === undefined) return null;
  return roundCny(unit * count);
}