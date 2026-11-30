/**
 * Per-IP rate limit tests: the signed entitlements webhook is never throttled,
 * even in a burst from the single Vortex worker egress IP, while every other
 * route from that IP still is.
 */

import { afterAll, describe, expect, it, mock } from "bun:test";
import { createHmac } from "node:crypto";

import { Elysia } from "elysia";

const SECRET = "test-billing-webhook-secret";

const realEnvConfig = await import("lib/config/env.config");
mock.module("lib/config/env.config", () => ({
  ...realEnvConfig,
  hasBilling: true,
  BILLING_WEBHOOK_SECRET: SECRET,
}));

const { default: entitlementsWebhook } = await import(
  "lib/entitlements/webhooks"
);
const { createRateLimit } = await import("./rateLimit");

afterAll(() => {
  mock.restore();
});

const MAX = 3;

/** An app behind the rate limit, every request from one client address */
const createApp = () =>
  new Elysia()
    .use(createRateLimit({ max: MAX, generator: () => "203.0.113.7" }))
    .use(entitlementsWebhook)
    .post("/graphql", () => ({ data: null }));

const delivery = (signed = true) => {
  const body = JSON.stringify({
    eventType: "entitlement.updated",
    entityType: "organization",
    entityId: "org-1",
    appId: "backfeed",
    featureKey: "max_members",
    value: -1,
    version: 1,
    timestamp: new Date().toISOString(),
  });
  const signature = createHmac("sha256", signed ? SECRET : "forged")
    .update(body)
    .digest("hex");

  return new Request("http://localhost/webhooks/entitlements", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-billing-signature": signature,
    },
    body,
  });
};

const graphql = () =>
  new Request("http://localhost/graphql", { method: "POST" });

describe("per-IP rate limit", () => {
  it("never throttles a burst of signed entitlement webhook deliveries", async () => {
    const app = createApp();

    for (let i = 0; i < MAX * 5; i++) {
      expect((await app.handle(delivery())).status).toBe(200);
    }
  });

  it("still throttles every other route from the same address", async () => {
    const app = createApp();

    for (let i = 0; i < MAX; i++) {
      expect((await app.handle(graphql())).status).toBe(200);
    }
    expect((await app.handle(graphql())).status).toBe(429);
  });

  it("does not spend the address's budget for other routes on webhook deliveries", async () => {
    const app = createApp();

    for (let i = 0; i < MAX * 5; i++) await app.handle(delivery());

    expect((await app.handle(graphql())).status).toBe(200);
  });

  it("still rejects an unsigned delivery, limit or not", async () => {
    const app = createApp();

    for (let i = 0; i < MAX * 2; i++) {
      expect((await app.handle(delivery(false))).status).toBe(401);
    }
  });
});
