import { createHmac, timingSafeEqual } from "node:crypto";

import { Elysia, t } from "elysia";
import { BILLING_WEBHOOK_SECRET, hasBilling } from "lib/config/env.config";
import {
  APP_ID,
  entitlementCacheTarget,
  invalidateEntitlements,
} from "lib/entitlements";

import type { BillingEntity } from "lib/entitlements";

/** Entitlement events that change a workspace's limits */
const ENTITLEMENT_EVENT_TYPES = new Set([
  "entitlement.created",
  "entitlement.updated",
  "entitlement.deleted",
]);

/** An entitlement change, reduced to what cache invalidation needs */
interface EntitlementChange {
  eventType: string;
  productId?: string;
  billingAccountId?: string;
  entity?: BillingEntity;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/**
 * Read an entitlement change from a Vortex delivery. Accepts the CloudEvent
 * envelope (`type: "aether.entitlement.*"`, ids under `data`) and the flat
 * shape a subscription transform produces (`eventType`, `billingAccountId`,
 * `entityType`/`entityId`, `productId`).
 * @returns The change, or null when the payload names no billing account or
 * entity to invalidate.
 */
const parseEntitlementChange = (body: unknown): EntitlementChange | null => {
  if (!isRecord(body)) return null;

  const isEnvelope = isRecord(body.data) && nonEmptyString(body.type);
  const data = isEnvelope ? (body.data as Record<string, unknown>) : body;

  // The subscription only carries `aether.entitlement.*`, and a transform run
  // on the bare event data has no type to copy, so an untyped delivery is
  // still an entitlement change
  const eventType =
    nonEmptyString(body.eventType) ??
    nonEmptyString(body.type)?.replace(/^aether\./, "") ??
    "entitlement.updated";

  const entityType = nonEmptyString(data.entityType);
  const entityId = nonEmptyString(data.entityId);
  // Only the event's own data names the customer workspace: the envelope
  // `organizationid` is the platform org that emitted it
  const organizationId = nonEmptyString(data.organizationId);

  const billingAccountId =
    nonEmptyString(data.billingAccountId) ??
    (entityType === "billingAccount" ? entityId : undefined);

  let entity: BillingEntity | undefined;

  if (organizationId) entity = entitlementCacheTarget(organizationId);
  else if ((entityType === "organization" || entityType === "user") && entityId)
    entity = { entityType, entityId };

  if (!billingAccountId && !entity) return null;

  return {
    eventType,
    productId: nonEmptyString(data.productId) ?? nonEmptyString(data.appId),
    billingAccountId,
    entity,
  };
};

/**
 * Verify HMAC-SHA256 signature from the entitlements service.
 */
const verifySignature = (
  payload: string,
  signature: string,
  secret: string,
): boolean => {
  try {
    const expectedSignature = createHmac("sha256", secret)
      .update(payload)
      .digest("hex");

    const signatureBuffer = Buffer.from(signature, "hex");
    const expectedBuffer = Buffer.from(expectedSignature, "hex");

    if (signatureBuffer.length !== expectedBuffer.length) {
      return false;
    }

    return timingSafeEqual(signatureBuffer, expectedBuffer);
  } catch {
    return false;
  }
};

/**
 * Entitlements webhook receiver.
 * Receives entitlement change events from the billing service (Aether), as
 * delivered by Vortex, and drops the cached entitlements of the workspace
 * whose Backfeed entitlements changed, so its next limit check sees the new
 * plan. Entitlements are at the organization level
 */
const entitlementsWebhook = new Elysia({ prefix: "/webhooks" }).post(
  "/entitlements",
  async ({ request, headers, set }) => {
    // Early return when billing is not configured
    if (!hasBilling) {
      set.status = 204;
      return { received: true };
    }

    // Fail closed: without a configured secret the caller cannot be
    // authenticated, so reject rather than process an unverified webhook
    if (!BILLING_WEBHOOK_SECRET) {
      console.warn(
        "BILLING_WEBHOOK_SECRET not set, rejecting unverifiable webhook",
      );
      set.status = 503;
      return { error: "Webhook secret not configured" };
    }

    // Checked before the body is read, so an unsigned request costs nothing
    const signature = headers["x-billing-signature"];
    if (!signature) {
      set.status = 401;
      return { error: "Missing signature" };
    }

    try {
      const rawBody = await request.text();

      if (!verifySignature(rawBody, signature, BILLING_WEBHOOK_SECRET)) {
        set.status = 401;
        return { error: "Invalid signature" };
      }

      let body: unknown;

      try {
        body = JSON.parse(rawBody);
      } catch {
        set.status = 400;
        return { error: "Invalid payload" };
      }

      const change = parseEntitlementChange(body);

      if (!change) {
        console.warn("Ignored entitlement event with no billing account");
      } else if (!ENTITLEMENT_EVENT_TYPES.has(change.eventType)) {
        console.warn(`Unhandled entitlement event type: ${change.eventType}`);
      } else if (!change.productId || change.productId === APP_ID) {
        // Another product's entitlements leave Backfeed limits untouched, so
        // only a Backfeed (or unnamed) product drops the cache
        const { entities, cleared } = invalidateEntitlements(change);

        console.log(
          `Entitlement ${change.eventType} cleared ${cleared} cached limit entries for ${entities.length} workspace(s)`,
        );
      }

      set.status = 200;
      return { received: true };
    } catch (err) {
      console.error("Error processing entitlements webhook:", err);
      set.status = 500;
      return { error: "Internal Server Error" };
    }
  },
  {
    headers: t.Object({
      "x-billing-signature": t.Optional(t.String()),
    }),
  },
);

export default entitlementsWebhook;
