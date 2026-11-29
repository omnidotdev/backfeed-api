/**
 * IDP organization slug lookup.
 *
 * Backfeed stores only the organization id; the workspace slug that app URLs
 * are keyed on lives in the IDP (Gatekeeper). Used to build links in emails.
 */

import { AUTH_BASE_URL } from "lib/config/env.config";

/** Cache TTL for a resolved slug, in milliseconds */
const CACHE_TTL_MS = 5 * 60 * 1000;

/** Request timeout in milliseconds */
const REQUEST_TIMEOUT_MS = 3000;

const slugCache = new Map<string, { slug: string; expiresAt: number }>();

/**
 * Resolve an organization's workspace slug from the IDP. Answers null when the
 * IDP is not configured, unreachable, or does not know the organization, so a
 * caller can leave a link out rather than build a broken one.
 */
export async function getOrgSlug(
  organizationId: string,
): Promise<string | null> {
  if (!AUTH_BASE_URL) return null;

  const cached = slugCache.get(organizationId);
  if (cached && cached.expiresAt > Date.now()) return cached.slug;

  try {
    const url = `${AUTH_BASE_URL.replace(/\/+$/, "")}/api/organization/${encodeURIComponent(organizationId)}`;
    const response = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return null;

    const { slug } = (await response.json()) as { slug?: unknown };
    if (typeof slug !== "string" || !slug) return null;

    slugCache.set(organizationId, {
      slug,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return slug;
  } catch (error) {
    console.warn(
      "[IDP] Failed to resolve organization slug:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}
