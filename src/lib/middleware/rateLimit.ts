import { rateLimit } from "elysia-rate-limit";

import type { Options } from "elysia-rate-limit";

/** Largest entitlement delivery the per-IP limit lets through uncounted */
const MAX_UNCOUNTED_BODY_BYTES = 64 * 1024;

/**
 * Whether a request skips the per-IP rate limit: an entitlement delivery
 * that carries a signature and declares a small body. The entitlements webhook
 * is HMAC-signed by Aether and delivered by the Vortex worker from one egress
 * IP, so a catalog change that touches many accounts arrives as a burst from a
 * single address; throttling it only delays the cache invalidation and piles
 * up retries. The handler reads the body before it can verify the signature,
 * so a request with no signature, or with a large or undeclared body, is still
 * counted
 */
const isRateLimitExempt = (request: Request): boolean => {
  if (
    request.method !== "POST" ||
    new URL(request.url).pathname !== "/webhooks/entitlements" ||
    !request.headers.get("x-billing-signature")
  ) {
    return false;
  }

  const declared = request.headers.get("content-length");
  return (
    declared !== null &&
    /^\d+$/.test(declared) &&
    Number(declared) <= MAX_UNCOUNTED_BODY_BYTES
  );
};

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
