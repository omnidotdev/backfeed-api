/**
 * Entitlements module for Backfeed.
 *
 * Thin wrapper around @omnidotdev/providers BillingProvider.
 * Maintains the same API surface for PostGraphile EXPORTABLE compatibility.
 *
 * Entitlements are queried at the ORGANIZATION level for bundle billing.
 */

import { isWithinLimit as checkLimit } from "@omnidotdev/providers";
import { ENTITLEMENTS_CACHE_TTL_MS, billing } from "lib/providers";

import type {
  EntitlementValue,
  EntitlementsResponse,
} from "@omnidotdev/providers";

/** Backfeed app ID for entitlements */
export const APP_ID = "backfeed";

/** An entity Aether bills and the billing provider caches entitlements by */
export interface BillingEntity {
  entityType: "organization" | "user";
  entityId: string;
}

/**
 * The billing provider cache target for a workspace, keyed on the organization
 * id Aether bills. The read path caches under it and an entitlement event
 * clears it, so both derive it here and cannot drift apart
 */
export const entitlementCacheTarget = (
  organizationId: string,
): BillingEntity => ({
  entityType: "organization",
  entityId: organizationId,
});

/**
 * Billing entities seen per Aether billing account. An entitlement event names
 * only the billing account, while the billing provider caches by entity, so
 * this maps the event back to the workspace keys it must drop. Bounded, least
 * recently read account evicted first: an evicted account only waits out the
 * provider's cache TTL for its next plan change
 */
const entitiesByBillingAccount = new Map<string, Map<string, BillingEntity>>();

/** Most billing accounts remembered at once */
const MAX_BILLING_ACCOUNTS = 10_000;

const entityKey = (entity: BillingEntity) =>
  `${entity.entityType}:${entity.entityId}`;

/**
 * Entitlement answers the billing provider currently caches, mirrored per cache
 * key (`<entityType>:<entityId>:<productId>`), so a clear can count the live
 * entries it removed when the installed provider returns no count. A fresh
 * fetch returns a new object while a cache hit returns the cached one, so a
 * new object marks a new cache entry
 */
const cachedAnswers = new Map<
  string,
  { answer: EntitlementsResponse; expiresAt: number }
>();

/**
 * Remember which billing account an entity's entitlements came from, so an
 * entitlement event naming that account can drop the entity's cache, and
 * mirror the provider's cache entry for the answer
 */
function recordBillingAccount(
  entity: BillingEntity,
  entitlements: EntitlementsResponse | null,
): void {
  // A missing account or an outage is never cached
  if (!entitlements) return;

  const answerKey = `${entityKey(entity)}:${APP_ID}`;

  if (cachedAnswers.get(answerKey)?.answer !== entitlements) {
    cachedAnswers.delete(answerKey);
    cachedAnswers.set(answerKey, {
      answer: entitlements,
      expiresAt: Date.now() + ENTITLEMENTS_CACHE_TTL_MS,
    });

    if (cachedAnswers.size > MAX_BILLING_ACCOUNTS) {
      const oldest = cachedAnswers.keys().next().value;
      if (oldest !== undefined) cachedAnswers.delete(oldest);
    }
  }

  const billingAccountId = entitlements.billingAccountId;
  if (!billingAccountId) return;

  const entities = entitiesByBillingAccount.get(billingAccountId) ?? new Map();

  entities.set(entityKey(entity), entity);

  // Reinsert so map order tracks recency, then evict the stalest account
  entitiesByBillingAccount.delete(billingAccountId);
  entitiesByBillingAccount.set(billingAccountId, entities);

  if (entitiesByBillingAccount.size > MAX_BILLING_ACCOUNTS) {
    const stalest = entitiesByBillingAccount.keys().next().value;
    if (stalest !== undefined) entitiesByBillingAccount.delete(stalest);
  }
}

/**
 * Default free-tier limits applied when no billing account exists.
 * Prevents hard failures for orgs that haven't been provisioned in Aether.
 * FALLBACK ONLY: every value mirrors the product catalog SSOT (omni-api
 * planConfigs, backfeed block); edit the catalog first, then this map
 */
// catalog-snapshot: backfeed max_projects max_feedback_users max_comments_per_post max_members max_admins (omni-api planConfigs.ts)
const DEFAULT_LIMITS: Record<string, Record<string, number>> = {
  max_projects: { free: 2 },
  // -1 = unlimited, mirroring the product catalog SSOT (omni-api planConfigs:
  // backfeed feedback is unlimited on every tier). The prior `15` was stale
  // drift that silently capped feedback for any org not yet provisioned in
  // Aether
  max_feedback_users: { free: -1 },
  max_comments_per_post: { free: 50 },
  // -1 = unlimited: every tier includes unlimited members and admins
  max_members: { free: -1, pro: -1, team: -1 },
  max_admins: { free: -1, pro: -1, team: -1 },
};

/** Tier type */
type Tier = "free" | "pro" | "team" | "enterprise";

const TIERS: readonly string[] = ["free", "pro", "team", "enterprise"];

const isTier = (value: string): value is Tier => TIERS.includes(value);

/**
 * Read a `tier` entitlement value. Aether sends the tier as a JSON string;
 * anything else (absent, a number, a boolean, an unknown name) is the free tier
 */
export const tierFromValue = (value: EntitlementValue | undefined): Tier =>
  typeof value === "string" && isTier(value) ? value : "free";

/** @knipignore Used by plugins */
export class EntitlementsUnavailableError extends Error {
  constructor(message: string) {
    super(`Entitlements service unavailable: ${message}`);
    this.name = "EntitlementsUnavailableError";
  }
}

/**
 * Fetch entitlements for an organization from the billing provider.
 */
async function getOrganizationEntitlements(
  organizationId: string,
): Promise<EntitlementsResponse | null> {
  if (!billing) return null;

  const entity = entitlementCacheTarget(organizationId);

  const entitlements = await billing.getEntitlements(
    entity.entityType,
    entity.entityId,
    APP_ID,
  );

  recordBillingAccount(entity, entitlements);

  return entitlements;
}

/**
 * Check if an organization is within its limit for a resource.
 * This is the primary function for authorization plugins.
 *
 * @param entity - Object with organizationId
 * @param limitKey - The limit key to check (e.g., "max_projects")
 * @param currentCount - Current count of resources
 * @param billingBypassOrgIds - Organization IDs exempt from billing limits
 */
export async function isWithinLimit(
  entity: { organizationId: string },
  limitKey: string,
  currentCount: number,
  billingBypassOrgIds: string[] = [],
): Promise<boolean> {
  // Bypass check for exempt organizations
  if (billingBypassOrgIds.includes(entity.organizationId)) {
    return true;
  }

  const entitlements = await getOrganizationEntitlements(entity.organizationId);

  return checkLimit(entitlements, limitKey, currentCount, DEFAULT_LIMITS);
}

/**
 * Check if an organization is within its limit.
 * Lower-level function without bypass logic.
 */
export async function checkOrganizationLimit(
  organizationId: string,
  limitKey: string,
  currentCount: number,
): Promise<boolean> {
  const entitlements = await getOrganizationEntitlements(organizationId);

  return checkLimit(entitlements, limitKey, currentCount, DEFAULT_LIMITS);
}

/**
 * Get the tier for an organization.
 * Returns "free" if org not found (no billing account yet).
 * @knipignore Used by scripts
 */
export async function getOrganizationTier(
  organizationId: string,
): Promise<Tier> {
  const entitlements = await getOrganizationEntitlements(organizationId);

  if (!entitlements) return "free";

  const tierEntitlement = entitlements.entitlements.find(
    (e) => e.featureKey === `${APP_ID}:tier` || e.featureKey === "tier",
  );

  return tierFromValue(tierEntitlement?.value);
}

/**
 * Drop an entity's cached entitlements.
 * @returns How many live cached entries were removed.
 */
function clearCachedEntitlements(entity: BillingEntity): number {
  const prefix = `${entityKey(entity)}:`;
  const now = Date.now();
  let mirrored = 0;

  for (const [key, { expiresAt }] of cachedAnswers) {
    if (!key.startsWith(prefix)) continue;
    if (now <= expiresAt) mirrored++;
    cachedAnswers.delete(key);
  }

  const removed: unknown = billing?.invalidateCache?.(
    entity.entityType,
    entity.entityId,
  );

  // A provider that predates the count returns nothing, so the mirror stands in
  return typeof removed === "number" ? removed : mirrored;
}

/**
 * Drop the cached entitlements of the workspaces an entitlement change names:
 * the entity itself, and every entity read under its billing account, so the
 * next limit check refetches them from Aether. An account never read here has
 * nothing cached to drop.
 * @returns The entities dropped, and how many live cached entries that removed.
 */
export function invalidateEntitlements({
  entity,
  billingAccountId,
}: {
  entity?: BillingEntity;
  billingAccountId?: string;
}): { entities: BillingEntity[]; cleared: number } {
  const dropped = new Map<string, BillingEntity>();

  if (entity) dropped.set(entityKey(entity), entity);

  if (billingAccountId)
    for (const [key, billed] of entitiesByBillingAccount.get(
      billingAccountId,
    ) ?? [])
      dropped.set(key, billed);

  let cleared = 0;
  for (const billed of dropped.values())
    cleared += clearCachedEntitlements(billed);

  return { entities: [...dropped.values()], cleared };
}
