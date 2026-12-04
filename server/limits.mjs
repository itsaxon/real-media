/**
 * In-memory abuse and spend guards for a LAN-accessible generation proxy.
 * There is deliberately no loopback-only gate: the owner decided colleagues on
 * the LAN may generate. The protections below replace that gate.
 */
import { LIMITS } from './config.mjs';
import { ApiError, roundCny } from './util.mjs';

export class RateLimiter {
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
    this.hits = new Map();
    this.lastSweep = Date.now();
  }

  take(key, now = Date.now()) {
    const bucket = this.hits.get(key) || [];
    const fresh = bucket.filter((ts) => now - ts < this.windowMs);
    if (fresh.length >= this.max) {
      const retryAfterMs = this.windowMs - (now - fresh[0]);
      this.hits.set(key, fresh);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
    }
    fresh.push(now);
    this.hits.set(key, fresh);
    if (now - this.lastSweep > this.windowMs * 5) {
      for (const [k, values] of this.hits) {
        const alive = values.filter((ts) => now - ts < this.windowMs);
        if (alive.length) this.hits.set(k, alive);
        else this.hits.delete(k);
      }
      this.lastSweep = now;
    }
    return { ok: true };
  }
}

export const jobLimiter = new RateLimiter(LIMITS.rateJobMax, LIMITS.rateJobWindowMs);
export const apiLimiter = new RateLimiter(LIMITS.rateApiMax, LIMITS.rateApiWindowMs);

const spend = {
  cny: 0,
  reservedCny: 0,
  limitCny: LIMITS.defaultSpendLimitCny,
};

export function getSpend() {
  return {
    cny: roundCny(spend.cny) ?? 0,
    limitCny: roundCny(spend.limitCny) ?? 0,
  };
}

export function setSpendLimit(limitCny) {
  const value = Number(limitCny);
  if (!Number.isFinite(value) || value < 0 || value > 100000) {
    throw new ApiError('BAD_REQUEST', 'limitCny 必须是 0–100000 之间的数字', 400);
  }
  spend.limitCny = roundCny(value);
  return getSpend();
}

/**
 * Reserves the estimate before the job starts so parallel jobs cannot all slip
 * under the limit. `null` means the provider has no CNY price (a custom
 * provider without one): it cannot be estimated, but a session that already
 * reached the limit is still blocked.
 */
export function reserveSpend(estimate) {
  const limit = spend.limitCny;
  if (spend.cny >= limit - 1e-9) {
    throw new ApiError(
      'SPEND_LIMIT',
      `本次会话已花费 ¥${(roundCny(spend.cny) ?? 0).toFixed(2)}，达到上限 ¥${limit.toFixed(2)}；请在设置中调整上限`,
      402,
    );
  }
  const reserve = typeof estimate === 'number' && Number.isFinite(estimate) && estimate > 0
    ? estimate
    : 0;
  if (reserve > 0 && spend.cny + spend.reservedCny + reserve > limit + 1e-9) {
    const remaining = Math.max(0, limit - spend.cny - spend.reservedCny);
    throw new ApiError(
      'SPEND_LIMIT',
      `本次预计 ¥${reserve.toFixed(2)} 将超过会话上限，剩余约 ¥${remaining.toFixed(2)}；请降低张数/尺寸或调整上限`,
      402,
    );
  }
  spend.reservedCny += reserve;
  return reserve;
}

/** Releases the reservation and records the actual cost (successful jobs only). */
export function settleSpend(reserved, actual) {
  spend.reservedCny = Math.max(0, spend.reservedCny - (Number.isFinite(reserved) ? reserved : 0));
  if (typeof actual === 'number' && Number.isFinite(actual) && actual > 0) {
    spend.cny = roundCny(spend.cny + actual) ?? spend.cny;
  }
}

export function resetSpendForTests() {
  spend.cny = 0;
  spend.reservedCny = 0;
  spend.limitCny = LIMITS.defaultSpendLimitCny;
}