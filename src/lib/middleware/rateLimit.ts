import { rateLimit } from "elysia-rate-limit";

import type { Options } from "elysia-rate-limit";

/**
 * Routes the per-IP rate limit never counts. The entitlements webhook is
 * HMAC-signed by Aether and delivered by the Vortex worker from one egress IP,
 * so a catalog change that touches many accounts arrives as a burst from a
 * single address; throttling it only delays the cache invalidation and piles
 * up retries. An unsigned or forged request is still rejected by the handler
 * before it does any work
 */
const UNLIMITED_ROUTES = new Set(["POST /webhooks/entitlements"]);

/** Whether a request skips the per-IP rate limit */
const isRateLimitExempt = (request: Request): boolean =>
  UNLIMITED_ROUTES.has(`${request.method} ${new URL(request.url).pathname}`);

/**
 * Per-IP rate limit (100 requests a minute) on every route except the signed
 * entitlements webhook
 * @param overrides - Option overrides, for tests
 */
export const createRateLimit = (overrides: Partial<Options> = {}) =>
  rateLimit({
    max: 100,
    duration: 60_000,
    skip: isRateLimitExempt,
    ...overrides,
  });
