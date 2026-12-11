/**
 * Unified job model. Every provider — synchronous or asynchronous upstream —
 * returns 202 {jobId}; the server owns the image bytes and exposes them through
 * /api/jobs/:id/images/:index. This keeps the browser contract uniform.
 */
import { randomUUID } from 'node:crypto';
import { LIMITS } from './config.mjs';
import { adapterFor } from './adapters/index.mjs';
import { ApiError, clampProgress } from './util.mjs';
import { reserveSpend, settleSpend } from './limits.mjs';
import { persistJobImages } from './output-store.mjs';

const jobs = new Map();
const queue = [];
let activeCount = 0;
let totalImageBytes = 0;

const ALLOWED_ERROR_CODES = new Set([
  'KEY_MISSING', 'AUTH_FAILED', 'QUOTA_EXCEEDED', 'CONTENT_BLOCKED',
  'TIMEOUT', 'RATE_LIMITED', 'SPEND_LIMIT', 'PROVIDER_ERROR', 'BAD_REQUEST',
]);

function jobImageBytes(job) {
  return job.images.reduce((sum, image) => sum + image.buffer.length, 0);
}

function removeJob(id) {
  const job = jobs.get(id);
  if (!job) return;
  totalImageBytes = Math.max(0, totalImageBytes - jobImageBytes(job));
  jobs.delete(id);
}

function settleReservation(job, actualCost) {
  if (job.reservationSettled) return;
  job.reservationSettled = true;
  settleSpend(job.reservation || 0, actualCost);
}

function pruneJobs(now = Date.now()) {
  for (const [id, job] of jobs) {
    if (job.state === 'queued' || job.state === 'running') continue;
    if (now - job.createdAt > LIMITS.jobTtlMs) removeJob(id);
  }
  if (jobs.size > LIMITS.maxJobs) {
    const finished = [...jobs.entries()]
      .filter(([, job]) => job.state !== 'queued' && job.state !== 'running')
      .sort((a, b) => a[1].createdAt - b[1].createdAt);
    for (const [id] of finished) {
      if (jobs.size <= LIMITS.maxJobs) break;
      removeJob(id);
    }
  }
}

function pruneForMemory() {
  while (totalImageBytes > LIMITS.maxImageBytes) {
    let oldest = null;
    for (const [id, job] of jobs) {
      if (job.state !== 'succeeded' || !job.images.length) continue;
      if (!oldest || job.createdAt < oldest.job.createdAt) oldest = { id, job };
    }
    if (!oldest) break;
    removeJob(oldest.id);
  }
}

function finalizeFailure(job, code, message) {
  if (job.state === 'succeeded') return;
  job.state = 'failed';
  job.progress = 1;
  job.finishedAt = job.finishedAt || Date.now();
  job.error = { code, message };
}

async function runJob(item) {
  const {
    job, provider, model, params, apiKey,
  } = item;
  if (job.canceled || job.state !== 'queued') return;
  job.state = 'running';
  job.startedAt = Date.now();
  job.progress = 0.05;

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    job.controller.abort();
  }, LIMITS.jobTimeoutMs);

  const ctx = {
    apiKey,
    signal: job.controller.signal,
    requestTimeoutMs: LIMITS.requestTimeoutMs,
    setProgress(value) {
      if (job.state !== 'running' || job.canceled) return;
      job.progress = clampProgress(Number(value) || 0);
    },
    throwIfCancelled() {
      if (job.canceled) throw new ApiError('BAD_REQUEST', '任务已取消', 499);
      if (timedOut) throw new ApiError('TIMEOUT', '生成超时，请稍后重试。', 504);
    },
  };

  try {
    const adapter = adapterFor(provider.protocol);
    const result = await adapter({ provider, model, params, ctx });
    if (job.canceled) return;
    if (!result?.images?.length) {
      throw new ApiError('PROVIDER_ERROR', '上游没有生成任何图片。', 502);
    }
    job.images = result.images;
    totalImageBytes += jobImageBytes(job);
    job.costCny = result.costCny ?? null;
    job.usage = result.usage ?? null;
    job.state = 'succeeded';
    job.progress = 1;
    job.finishedAt = Date.now();
    job.error = null;
    settleReservation(job, job.costCny);
    // The job is already succeeded: persistence runs off the response path and
    // a disk failure can only produce one warning, never a state change.
    persistJobImages(job).catch((err) => {
      console.warn(`[output-store] 原图落盘失败 ${job.id}: ${err && err.message ? err.message : err}`);
    });
    pruneForMemory();
  } catch (err) {
    // Stop sibling upstream calls as soon as one of them fails.
    job.controller.abort();
    if (job.canceled) {
      finalizeFailure(job, 'BAD_REQUEST', '任务已取消');
      settleReservation(job, null);
      return;
    }
    let code = err instanceof ApiError ? err.code : 'PROVIDER_ERROR';
    if (timedOut || code === 'TIMEOUT') code = 'TIMEOUT';
    if (!ALLOWED_ERROR_CODES.has(code)) code = 'PROVIDER_ERROR';
    const fallback = code === 'TIMEOUT'
      ? '生成超时，请稍后重试。'
      : '生成失败，请稍后重试。';
    const message = err instanceof ApiError && err.message ? err.message : fallback;
    finalizeFailure(job, code, message);
    settleReservation(job, null);
  } finally {
    clearTimeout(timer);
    if (!job.finishedAt) job.finishedAt = Date.now();
  }
}

function pump() {
  while (activeCount < LIMITS.maxConcurrentJobs && queue.length) {
    const item = queue.shift();
    if (!item || item.job.state !== 'queued') continue;
    activeCount += 1;
    runJob(item)
      .catch(() => {
        // runJob handles its own errors; this is a last-resort guard.
        finalizeFailure(item.job, 'PROVIDER_ERROR', '生成失败，请稍后重试。');
        settleReservation(item.job, null);
      })
      .finally(() => {
        activeCount = Math.max(0, activeCount - 1);
        pump();
      });
  }
}

/**
 * Validates queue capacity, reserves the estimated spend, then starts the job.
 * Returns the job id used by POST /api/generate → 202 {jobId}.
 */
export function enqueueJob({
  provider, model, params, estimatedCost, apiKey,
}) {
  if (activeCount >= LIMITS.maxConcurrentJobs && queue.length >= LIMITS.maxQueuedJobs) {
    throw new ApiError('RATE_LIMITED', '生成队列已满，请稍后再试。', 429);
  }
  const reservation = reserveSpend(estimatedCost);
  let id = randomUUID();
  while (jobs.has(id)) id = randomUUID();
  // Ratio/tier are catalogue facts, not request fields; the persisted metadata
  // needs them for a synced work to look exactly like an in-memory sync.
  const sizeEntry = Array.isArray(model.sizes)
    ? model.sizes.find((size) => Number(size.width) === Number(params.width)
      && Number(size.height) === Number(params.height))
    : null;
  const job = {
    id,
    state: 'queued',
    progress: 0,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    images: [],
    costCny: null,
    usage: null,
    error: null,
    canceled: false,
    reservation,
    reservationSettled: false,
    controller: new AbortController(),
    providerId: provider.id,
    modelId: model.id,
    count: params.count,
    ratio: sizeEntry?.ratio || '',
    tier: sizeEntry?.tier || '',
    // Kept for gallery sync: the original prompt and display name are not part
    // of the public job payload, and they must survive until the user syncs.
    // Reference image buffers are not retained on job metadata once execution ends.
    params: { ...params, images: undefined, refCount: Array.isArray(params.images) ? params.images.length : 0 },
    modelLabel: model.label,
    providerLabel: provider.label,
    // Server-generated base seed for internal records (never sent to Ark).
    // Multi-image adapters use seed + index per upstream call.
    seed: params.seed ?? null,
  };
  jobs.set(id, job);
  queue.push({
    job, provider, model, params, apiKey,
  });
  pump();
  return id;
}

export function getJob(id) {
  const job = jobs.get(id);
  if (!job) return null;
  return {
    state: job.state,
    progress: Math.round((job.state === 'succeeded' ? 1 : job.progress) * 100) / 100,
    elapsedMs: Math.max(0, Math.round((job.finishedAt || Date.now()) - (job.startedAt || job.createdAt))),
    images: job.images.map((image, index) => ({
      url: `/api/jobs/${job.id}/images/${index}`,
      mime: image.mime,
      bytes: image.buffer.length,
      width: image.width,
      height: image.height,
    })),
    costCny: job.costCny,
    usage: job.usage,
    seed: job.seed,
    error: job.error,
  };
}

export function getJobImageMeta(id, index) {
  const job = jobs.get(id);
  if (!job) return null;
  const image = job.images[index];
  if (!image) return null;
  return {
    image,
    providerId: job.providerId,
    modelId: job.modelId,
    index,
  };
}

export function getJobImage(id, index) {
  const job = jobs.get(id);
  if (!job) return null;
  const image = job.images[index];
  if (!image) return null;
  return image;
}

/**
 * Source data for POST /api/gallery/sync. Mirrors getJobImageMeta but adds
 * the prompt and model label kept on the job; never exposed by GET /api/jobs.
 */
export function getJobSyncMeta(id, index) {
  const job = jobs.get(id);
  if (!job) return null;
  const image = job.images[index];
  if (!image) return null;
  return {
    state: job.state,
    image,
    prompt: job.params && typeof job.params.prompt === 'string'
      ? job.params.prompt
      : '',
    modelLabel: job.modelLabel || '',
    modelId: job.modelId || '',
    index,
  };
}

export function cancelJob(id) {
  const job = jobs.get(id);
  if (!job) throw new ApiError('BAD_REQUEST', '任务不存在或已过期', 404);
  if (job.state === 'succeeded' || job.state === 'failed') return true;
  job.canceled = true;
  if (job.state === 'queued') {
    const index = queue.findIndex((item) => item.job === job);
    if (index >= 0) queue.splice(index, 1);
    finalizeFailure(job, 'BAD_REQUEST', '任务已取消');
    settleReservation(job, null);
    return true;
  }
  job.controller.abort();
  finalizeFailure(job, 'BAD_REQUEST', '任务已取消');
  settleReservation(job, null);
  return true;
}

export function jobStats() {
  return { activeCount, queued: queue.length, total: jobs.size, totalImageBytes };
}

// Keep memory bounded without holding the process open.
setInterval(() => {
  pruneJobs();
  pruneForMemory();
}, 60 * 1000).unref();