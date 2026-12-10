/**
 * Provider listing, configuration persistence and the "test connection" probe.
 * Nothing here ever returns or logs the value of an API key.
 */
import {
  apiKeyFor, getFileEntries, keyPresent, mergedProviders, publicProviders,
  reloadConfigFile, resolveProviderModel, saveFileEntries,
} from './config.mjs';
import { getSpend } from './limits.mjs';
import {
  ApiError, fetchJson, joinUrl, redact,
} from './util.mjs';

export function listProvidersPayload() {
  return { providers: publicProviders(), spend: getSpend() };
}

export function reloadProvidersPayload() {
  reloadConfigFile();
  return listProvidersPayload();
}

export function getProviderConfigPayload() {
  return { providers: getFileEntries() };
}

export function saveProviderConfigPayload(body) {
  saveFileEntries(body?.providers);
  return { ok: true };
}

export { resolveProviderModel };

function mapProbeStatus(status, provider, apiKey) {
  const detail = redact(`HTTP ${status}`, [apiKey, provider.envVar]);
  if (status === 401 || status === 403) {
    return new ApiError(
      'AUTH_FAILED',
      `鉴权失败，请检查环境变量 ${provider.envVar} 是否有权限。`,
      401,
    );
  }
  if (status === 429) {
    return new ApiError('RATE_LIMITED', '上游正在限流，请稍后再测试。', 429);
  }
  if (status === 404) {
    return new ApiError('PROVIDER_ERROR', `Base URL 或接口路径不正确（${detail}）。`, 502);
  }
  if (status >= 500) {
    return new ApiError('PROVIDER_ERROR', `上游服务异常（${detail}）。`, 502);
  }
  // 400/422 with an authenticated request means the key reached the service.
  return null;
}

async function probeArk(provider, apiKey) {
  const response = await fetchJson(joinUrl(provider.baseUrl, '/models'), {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    timeoutMs: 15000,
    maxBytes: 4 * 1024 * 1024,
  });
  if (response.status === 200) return;
  throw mapProbeStatus(response.status, provider, apiKey)
    || new ApiError('PROVIDER_ERROR', `火山方舟未通过连通性检查（HTTP ${response.status}）。`, 502);
}

async function probeOpenAi(provider, apiKey) {
  const response = await fetchJson(joinUrl(provider.baseUrl, '/models'), {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    timeoutMs: 15000,
    maxBytes: 4 * 1024 * 1024,
  });
  if (response.status >= 200 && response.status < 300) return;
  if (response.status === 404) {
    // Many images-only gateways do not implement /models. A root response
    // still proves the host is reachable; auth cannot be probed cheaply.
    const root = await fetchJson(joinUrl(provider.baseUrl, '/'), {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: '*/*' },
      timeoutMs: 15000,
      maxBytes: 256 * 1024,
    });
    if (root.status === 401 || root.status === 403) {
      throw new ApiError('AUTH_FAILED', `鉴权失败，请检查环境变量 ${provider.envVar}。`, 401);
    }
    return;
  }
  throw mapProbeStatus(response.status, provider, apiKey)
    || new ApiError('PROVIDER_ERROR', `${provider.label || 'OpenAI'} 未通过连通性检查（HTTP ${response.status}）。`, 502);
}

/**
 * Connectivity probe. Returns {ok,latencyMs,error} with HTTP 200 even when the
 * probe fails, so the client can render the reason without a fetch error.
 */
export async function testProvider(providerId) {
  const provider = mergedProviders().find((p) => p.id === providerId);
  if (!provider) {
    throw new ApiError('BAD_REQUEST', `未知提供商：${providerId || '(空)'}`, 400);
  }
  if (!keyPresent(provider)) {
    return {
      ok: false,
      latencyMs: 0,
      error: {
        code: 'KEY_MISSING',
        message: `未检测到环境变量 ${provider.envVar}；请先设置后重启服务进程。`,
      },
    };
  }
  const apiKey = apiKeyFor(provider);
  const started = Date.now();
  try {
    if (provider.protocol === 'ark-images') await probeArk(provider, apiKey);
    else if (provider.protocol === 'openai-images') await probeOpenAi(provider, apiKey);
    else throw new ApiError('BAD_REQUEST', `不支持的协议：${provider.protocol}`, 400);
    return { ok: true, latencyMs: Date.now() - started, error: null };
  } catch (err) {
    const latencyMs = Date.now() - started;
    if (err instanceof ApiError) {
      return { ok: false, latencyMs, error: { code: err.code, message: err.message } };
    }
    return {
      ok: false,
      latencyMs,
      error: {
        code: 'PROVIDER_ERROR',
        message: redact('连通性检查失败，请检查网络或 Base URL。', [apiKey, provider.envVar]),
      },
    };
  }
}