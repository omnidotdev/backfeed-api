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

/**
 * An entitlement delivery: signed with the webhook secret (or forged, or with
 * no signature at all), declaring its real length unless told otherwise
 */
const delivery = ({
  signature = "valid",
  contentLength = "actual",
}: {
  signature?: "valid" | "forged" | "none";
  contentLength?: "actual" | "none" | number;
} = {}) => {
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
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (signature !== "none") {
    headers["x-billing-signature"] = createHmac(
      "sha256",
      signature === "valid" ? SECRET : "forged",
    )
      .update(body)
      .digest("hex");
  }
  if (contentLength !== "none") {
    headers["content-length"] = String(
      contentLength === "actual" ? body.length : contentLength,
    );
  }

  return new Request("http://localhost/webhooks/entitlements", {
    method: "POST",
    headers,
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

  it("rejects a forged delivery, throttled or not", async () => {
    const app = createApp();

    for (let i = 0; i < MAX * 2; i++) {
      expect((await app.handle(delivery({ signature: "forged" }))).status).toBe(
        401,
      );
    }
  });

  it("still counts a delivery that carries no signature", async () => {
    const app = createApp();

    for (let i = 0; i < MAX; i++) {
      expect((await app.handle(delivery({ signature: "none" }))).status).toBe(
        401,
      );
    }
    expect((await app.handle(delivery({ signature: "none" }))).status).toBe(
      429,
    );
  });

  it("still counts a signed delivery whose body is large or undeclared", async () => {
    for (const contentLength of [64 * 1024 + 1, "none"] as const) {
      const app = createApp();

      for (let i = 0; i < MAX; i++) {
        expect((await app.handle(delivery({ contentLength }))).status).toBe(
          200,
        );
      }
      expect((await app.handle(delivery({ contentLength }))).status).toBe(429);
    }
  });

  it("refuses an unsigned delivery without reading its body", async () => {
    const app = createApp();
    let read = false;
    // No high-water mark, so the stream is only pulled when someone reads it
    const body = new ReadableStream(
      {
        pull() {
          read = true;
          throw new Error("the body was read");
        },
      },
      { highWaterMark: 0 },
    );

    const res = await app.handle(
      new Request("http://localhost/webhooks/entitlements", {
        method: "POST",
        headers: { "content-length": "10" },
        body,
      }),
    );

    expect(res.status).toBe(401);
    expect(read).toBe(false);
  });
});

describe("per-IP rate limit client address", () => {
  /** An app behind the default key generator */
  const createKeyedApp = () =>
    new Elysia()
      .use(createRateLimit({ max: 1 }))
      .post("/graphql", () => ({ data: null }));

  const from = (forwardedFor: string, realIp?: string) =>
    new Request("http://localhost/graphql", {
      method: "POST",
      headers: {
        "x-forwarded-for": forwardedFor,
        ...(realIp ? { "x-real-ip": realIp } : {}),
      },
    });

  it("gives each client the ingress recorded its own budget", async () => {
    const app = createKeyedApp();

    expect((await app.handle(from("198.51.100.1"))).status).toBe(200);
    expect((await app.handle(from("198.51.100.1"))).status).toBe(429);
    expect((await app.handle(from("198.51.100.2"))).status).toBe(200);
  });

  it("ignores client-written x-forwarded-for entries and x-real-ip", async () => {
    const app = createKeyedApp();

    expect(
      (await app.handle(from("1.1.1.1, 198.51.100.3", "10.0.0.1"))).status,
    ).toBe(200);
    expect(
      (await app.handle(from("2.2.2.2, 198.51.100.3", "10.0.0.2"))).status,
    ).toBe(429);
  });
});
