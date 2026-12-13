/**
 * Authorization module for Backfeed.
 *
 * Thin wrapper around @omnidotdev/providers AuthzProvider.
 * Maintains the same API surface for PostGraphile EXPORTABLE compatibility.
 */

import { AUTHZ_API_URL } from "lib/config/env.config";
import { authz } from "lib/providers";

import { enqueueWardenSync } from "./syncQueue";

import type {
  AuthzProvider,
  PermissionCheck,
  PermissionCheckResult,
  WardenRelation,
  WardenResourceType,
} from "@omnidotdev/providers";

export { default as authzRoutes } from "./routes";
export {
  enqueueWardenSync,
  startWardenSyncPoller,
  stopWardenSyncPoller,
} from "./syncQueue";
export * from "./types";

/**
 * Check if AuthZ is enabled and configured.
 * Exported as a function (not a value) so graphile-export handles it correctly.
 */
export function isAuthzEnabled(): boolean {
  return !!AUTHZ_API_URL;
}

/**
 * Check if a user has permission on a resource.
 * Exported for graphile-export EXPORTABLE compatibility.
 */
export async function checkPermission<T extends WardenResourceType>(
  userId: string,
  resourceType: T,
  resourceId: string,
  permission: WardenRelation<T>,
  requestCache?: Map<string, boolean>,
): Promise<boolean> {
  if (!isAuthzEnabled()) return true;

  return authz!.checkPermission(
    userId,
    resourceType,
    resourceId,
    permission,
    requestCache,
  );
}

/**
 * Check if an identity is an admin of an organization (the moderation gate).
 * Exported for graphile-export EXPORTABLE compatibility.
 */
export async function isOrganizationAdmin(
  identityProviderId: string,
  organizationId: string,
): Promise<boolean> {
  return checkPermission(
    identityProviderId,
    "organization",
    organizationId,
    "admin",
  );
}

/**
 * Batch check multiple permissions in a single API call.
 */
export async function checkPermissionsBatch(
  checks: PermissionCheck[],
  requestCache?: Map<string, boolean>,
): Promise<PermissionCheckResult[]> {
  if (!isAuthzEnabled()) {
    return checks.map((check) => ({ ...check, allowed: true }));
  }

  if (!authz!.checkPermissionsBatch) {
    const results: PermissionCheckResult[] = [];
    for (const check of checks) {
      const allowed = await authz!.checkPermission(
        check.userId,
        check.resourceType,
        check.resourceId,
        check.permission,
        requestCache,
      );
      results.push({ ...check, allowed });
    }
    return results;
  }

  return authz!.checkPermissionsBatch(checks, requestCache);
}

/** Collaborators for a tuple sync, defaulted to the configured ones */
interface TupleSyncDeps {
  /** Authorization provider; the sync is skipped when there is none */
  provider?: AuthzProvider;
  /** Queues a failed sync for durable retry */
  enqueue?: typeof enqueueWardenSync;
}

/**
 * Run a tuple write or delete, queueing it for retry when it fails. The
 * provider reports a refused or unreachable Warden as `{ success: false }`
 * rather than throwing, so both outcomes are queued
 */
async function syncTuples(
  operation: "write" | "delete",
  tuples: Array<{ user: string; relation: string; object: string }>,
  { provider = authz, enqueue = enqueueWardenSync }: TupleSyncDeps = {},
): Promise<void> {
  const sync =
    operation === "write" ? provider?.writeTuples : provider?.deleteTuples;

  if (!sync) return;

  try {
    const result = await sync.call(provider, tuples);

    if (!result.success) {
      console.error(
        `[AuthZ] Tuple ${operation} failed, enqueuing for retry:`,
        result.error,
      );
      await enqueue(operation, tuples, new Error(result.error));
    }
  } catch (error) {
    console.error(
      `[AuthZ] Tuple ${operation} failed, enqueuing for retry:`,
      error,
    );
    await enqueue(operation, tuples, error);
  }
}

/**
 * Write tuples to the authorization store.
 * Enqueues for retry on failure to prevent silent tuple loss.
 * Exported for graphile-export EXPORTABLE compatibility.
 */
export async function writeTuples(
  tuples: Array<{ user: string; relation: string; object: string }>,
  deps?: TupleSyncDeps,
): Promise<void> {
  await syncTuples("write", tuples, deps);
}

/**
 * Delete tuples from the authorization store.
 * Enqueues for retry on failure to prevent silent tuple loss.
 * Exported for graphile-export EXPORTABLE compatibility.
 */
export async function deleteTuples(
  tuples: Array<{ user: string; relation: string; object: string }>,
  deps?: TupleSyncDeps,
): Promise<void> {
  await syncTuples("delete", tuples, deps);
}

/**
 * Build a cache key for a permission check.
 */
export function buildPermissionCacheKey(
  userId: string,
  resourceType: string,
  resourceId: string,
  permission: string,
): string {
  return `${userId}:${resourceType}:${resourceId}:${permission}`;
}

/**
 * Invalidate cached permissions matching a pattern.
 */
export function invalidatePermissionCache(pattern: string): void {
  authz?.invalidateCache?.(pattern);
}

/**
 * Clear all cached permissions.
 */
export function clearPermissionCache(): void {
  authz?.clearCache?.();
}
