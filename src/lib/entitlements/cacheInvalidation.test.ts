import {
  afterAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { createHmac } from "node:crypto";

import { createBillingProvider } from "@omnidotdev/providers/billing";
// Captured before any mock.module call below (so it is always the real,
// unmocked module): every scenario spreads this and overrides only
// BILLING_WEBHOOK_SECRET, so a fresh cache-busted import of ./webhooks (or any
// other consumer of lib/config/env.config resolved after these tests run)
// still finds every other real export rather than a SyntaxError for a name
// missing from a partial mock
import * as realEnvConfig from "lib/config/env.config";

/**
 * Entitlement events must drop exactly the cache entries the billing provider keeps
 * for the affected workspace. The real Aether provider is used (only Aether's
 * HTTP API is faked) so the test exercises the provider's own cache keys,
 * which is where a mismatch would hide.
 *
 * Bun's module registry is process-wide, so ./webhooks and ./index are loaded
 * cache-busted after the mocks they must observe, and every mock carries the
 * real module's other exports so later files still link.
 */

const SECRET = "test-billing-secret";
const AETHER_URL = "http://aether.test";

const ORG_A = "org-a";
const ORG_B = "org-b";
const ACCOUNT_A = "billing-account-a";
const ACCOUNT_B = "billing-account-b";

const billingAccounts: Record<string, string> = {
  [ORG_A]: ACCOUNT_A,
  [ORG_B]: ACCOUNT_B,
};

/** Tier Aether currently reports per workspace */
const tiers: Record<string, string> = {};

/** Aether entitlement fetches per workspace */
const fetches: Record<string, number> = {};

const realFetch = globalThis.fetch;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== AETHER_URL) return realFetch(input, init);

  // /entitlements/:appId/:entityType/:entityId
  const [, , appId, entityType, entityId = ""] = url.pathname.split("/");
  fetches[entityId] = (fetches[entityId] ?? 0) + 1;

  return Response.json({
    billingAccountId: billingAccounts[entityId],
    entityType,
    entityId,
    appId,
    entitlementVersion: 1,
    entitlements: [{ featureKey: "tier", value: tiers[entityId] }],
  });
}) as typeof fetch;

afterAll(() => {
  globalThis.fetch = realFetch;
});

const realProviders: typeof import("lib/providers") = await import(
  `../providers/index.ts?real=${"cache-invalidation"}`
);

/** The real Aether billing provider, its HTTP faked above */
const billing = createBillingProvider({
  provider: "aether",
  baseUrl: AETHER_URL,
  serviceApiKey: "test-service-key",
  appId: "backfeed",
});

mock.module("lib/providers", () => ({ ...realProviders, billing }));

// A fresh entitlements instance bound to the provider above, which the
// webhook (importing "lib/entitlements") must share
const entitlements: typeof import("lib/entitlements") = await import(
  `./index.ts?real=${"cache-invalidation"}`
);

mock.module("lib/entitlements", () => entitlements);

mock.module("lib/config/env.config", () => ({
  ...realEnvConfig,
  hasBilling: true,
  BILLING_WEBHOOK_SECRET: SECRET,
}));

/**
 * Cache-busting re-import of ./webhooks. Interpolating into the template
 * literal (rather than a plain string) keeps the specifier non-literal, so
 * tsc does not attempt to statically resolve a module path that only Bun's
 * runtime import understands (mirrors lib/entitlements/index.test.ts).
 */
const importWebhooks = (scenario: string) =>
  import(`./webhooks?case=${scenario}`);

const { default: entitlementsWebhook } = await importWebhooks("signed");

const sign = (body: string) =>
  createHmac("sha256", SECRET).update(body).digest("hex");

const send = (body: unknown, signature?: string | null) => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);

  return entitlementsWebhook.handle(
    new Request("http://localhost/webhooks/entitlements", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(signature === null
          ? {}
          : { "x-billing-signature": signature ?? sign(raw) }),
      },
      body: raw,
    }),
  );
};

/** A Vortex envelope delivery of an Aether entitlement event */
const envelope = (data: Record<string, unknown>, type = "updated") => ({
  specversion: "1.0",
  id: crypto.randomUUID(),
  type: `aether.entitlement.${type}`,
  source: "omni.aether",
  time: new Date().toISOString(),
  // The platform org that emitted the event, never the customer workspace
  organizationid: ORG_B,
  data: { appId: "backfeed", featureKey: "tier", version: 2, ...data },
});

/** The flat shape the envelope-mode subscription transform delivers */
const transformed = (billingAccountId: string, type = "updated") => ({
  eventType: `entitlement.${type}`,
  entityType: "billingAccount",
  entityId: billingAccountId,
  productId: "backfeed",
  featureKey: "tier",
  value: "team",
  version: 2,
  timestamp: new Date().toISOString(),
  billingAccountId,
});

beforeEach(async () => {
  tiers[ORG_A] = "pro";
  tiers[ORG_B] = "pro";

  // Warm both workspaces' caches
  await entitlements.getOrganizationTier(ORG_A);
  await entitlements.getOrganizationTier(ORG_B);

  fetches[ORG_A] = 0;
  fetches[ORG_B] = 0;
});

const expectNothingRefetched = async () => {
  await entitlements.getOrganizationTier(ORG_A);
  await entitlements.getOrganizationTier(ORG_B);
  expect(fetches).toMatchObject({ [ORG_A]: 0, [ORG_B]: 0 });
};

describe("entitlements webhook signature gate", () => {
  test("rejects with 503 and drops no cache when the secret is not configured", async () => {
    mock.module("lib/config/env.config", () => ({
      ...realEnvConfig,
      hasBilling: true,
      BILLING_WEBHOOK_SECRET: undefined,
    }));
    const { default: unconfigured } = await importWebhooks("unconfigured");

    // A well-formed signature header is present; without a configured secret
    // it still cannot be verified and must be rejected
    const raw = JSON.stringify(envelope({ billingAccountId: ACCOUNT_A }));
    const res = await unconfigured.handle(
      new Request("http://localhost/webhooks/entitlements", {
        method: "POST",
        headers: { "x-billing-signature": sign(raw) },
        body: raw,
      }),
    );

    // Mocks rebind live, so restore the secret for the other scenarios
    mock.module("lib/config/env.config", () => ({
      ...realEnvConfig,
      hasBilling: true,
      BILLING_WEBHOOK_SECRET: SECRET,
    }));

    expect(res.status).toBe(503);
    await expectNothingRefetched();
  });

  test("rejects a missing signature with 401", async () => {
    const res = await send(envelope({ billingAccountId: ACCOUNT_A }), null);
    expect(res.status).toBe(401);
    await expectNothingRefetched();
  });

  test("rejects a wrong signature with 401", async () => {
    const res = await send(
      envelope({ billingAccountId: ACCOUNT_A }),
      "0".repeat(64),
    );
    expect(res.status).toBe(401);
    await expectNothingRefetched();
  });
});

describe("entitlement events invalidate cached plan limits", () => {
  test("serves repeat reads from the cache", async () => {
    await expectNothingRefetched();
  });

  test("an envelope for a workspace's billing account refetches only that workspace", async () => {
    tiers[ORG_A] = "team";
    tiers[ORG_B] = "team";

    const res = await send(envelope({ billingAccountId: ACCOUNT_A }));
    expect(res.status).toBe(200);

    expect(await entitlements.getOrganizationTier(ORG_A)).toBe("team");
    expect(fetches[ORG_A]).toBe(1);

    // Unrelated workspace keeps its cached (old) plan
    expect(await entitlements.getOrganizationTier(ORG_B)).toBe("pro");
    expect(fetches[ORG_B]).toBe(0);
  });

  test("the envelope-mode transform shape refetches only that workspace", async () => {
    tiers[ORG_B] = "team";

    const res = await send(transformed(ACCOUNT_B, "deleted"));
    expect(res.status).toBe(200);

    expect(await entitlements.getOrganizationTier(ORG_B)).toBe("team");
    await entitlements.getOrganizationTier(ORG_A);
    expect(fetches).toMatchObject({ [ORG_A]: 0, [ORG_B]: 1 });
  });

  test("the data-mode transform shape (no eventType) still refetches", async () => {
    // The data-mode transform has no CloudEvent type to copy into `eventType`
    const { eventType: _untyped, ...flat } = transformed(ACCOUNT_A);
    const res = await send(flat);
    expect(res.status).toBe(200);

    await entitlements.getOrganizationTier(ORG_A);
    await entitlements.getOrganizationTier(ORG_B);
    expect(fetches).toMatchObject({ [ORG_A]: 1, [ORG_B]: 0 });
  });

  test("an event naming the workspace invalidates it directly", async () => {
    await send(envelope({ billingAccountId: "unseen", organizationId: ORG_B }));

    await entitlements.getOrganizationTier(ORG_A);
    await entitlements.getOrganizationTier(ORG_B);
    expect(fetches).toMatchObject({ [ORG_A]: 0, [ORG_B]: 1 });
  });
});

describe("the cleared-entries log line", () => {
  /** Capture what the handler logs while sending */
  const logged = async (send: () => Promise<unknown>) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await send();
      return log.mock.calls
        .map((args) => args.map(String).join(" "))
        .filter((line) => line.startsWith("Entitlement "));
    } finally {
      log.mockRestore();
    }
  };

  test("counts the live cached entries a change removed", async () => {
    expect(
      await logged(() => send(envelope({ billingAccountId: ACCOUNT_A }))),
    ).toEqual([
      "Entitlement entitlement.updated cleared 1 cached limit entries for 1 workspace(s)",
    ]);

    // The entry is gone, so a repeat clears nothing
    expect(
      await logged(() => send(envelope({ billingAccountId: ACCOUNT_A }))),
    ).toEqual([
      "Entitlement entitlement.updated cleared 0 cached limit entries for 1 workspace(s)",
    ]);
  });

  test("an account never read here clears nothing", async () => {
    expect(
      await logged(() => send(envelope({ billingAccountId: "never-read" }))),
    ).toEqual([
      "Entitlement entitlement.updated cleared 0 cached limit entries for 0 workspace(s)",
    ]);
  });
});

describe("ignored entitlement events keep every cache", () => {
  test("rejects a body that is not JSON", async () => {
    const res = await send("{not json");
    expect(res.status).toBe(400);
    await expectNothingRefetched();
  });

  test.each([
    ["an array", [ACCOUNT_A]],
    ["a JSON string", JSON.stringify(ACCOUNT_A)],
    ["an empty object", {}],
    ["no ids", envelope({ billingAccountId: undefined })],
    ["blank ids", envelope({ billingAccountId: "", organizationId: "" })],
    ["a non-string id", envelope({ billingAccountId: { id: ACCOUNT_A } })],
  ])("ignores %s", async (_label, body) => {
    const res = await send(body);
    expect(res.status).toBe(200);
    await expectNothingRefetched();
  });

  test("ignores another product's entitlements", async () => {
    await send(envelope({ billingAccountId: ACCOUNT_A, appId: "arbor" }));
    await expectNothingRefetched();
  });

  test("ignores events that are not entitlement changes", async () => {
    await send({
      ...envelope({ billingAccountId: ACCOUNT_A }),
      type: "aether.subscription.changed",
    });
    await expectNothingRefetched();
  });
});

describe("the read path and the entitlement handler share one cache key", () => {
  const ORG_C = "org-c";
  const ACCOUNT_C = "billing-account-c";

  billingAccounts[ORG_C] = ACCOUNT_C;

  /**
   * Read workspace C through the real read path, send `event` through the real
   * handler, then read again
   * @returns The arguments the read path cached under and the handler cleared,
   * and how many reads after the event reached Aether
   */
  const readThenSend = async (event: unknown) => {
    // Start cold so the first read writes the provider cache entry
    billing.clearCache?.();

    const read = spyOn(billing, "getEntitlements");
    const invalidate = spyOn(billing, "invalidateCache");

    try {
      fetches[ORG_C] = 0;
      await entitlements.getOrganizationTier(ORG_C);
      await entitlements.getOrganizationTier(ORG_C);
      // The second read was served from the cache entry the first one wrote
      expect(fetches[ORG_C]).toBe(1);

      const res = await send(event);
      expect(res.status).toBe(200);

      fetches[ORG_C] = 0;
      await entitlements.getOrganizationTier(ORG_C);

      return {
        readArgs: read.mock.calls,
        clearArgs: invalidate.mock.calls,
        refetched: fetches[ORG_C],
      };
    } finally {
      read.mockRestore();
      invalidate.mockRestore();
    }
  };

  test.each([
    ["names the workspace's billing account", { billingAccountId: ACCOUNT_C }],
    [
      "names the workspace",
      { billingAccountId: "unseen", organizationId: ORG_C },
    ],
  ])("an event that %s clears the key the read wrote", async (_label, data) => {
    const { readArgs, clearArgs, refetched } = await readThenSend(
      envelope(data),
    );

    // Both sides key on the shared helper's target, so neither can change its
    // key shape alone
    const { entityType, entityId } = entitlements.entitlementCacheTarget(ORG_C);

    expect(readArgs).toEqual([
      [entityType, entityId, entitlements.APP_ID],
      [entityType, entityId, entitlements.APP_ID],
      [entityType, entityId, entitlements.APP_ID],
    ]);
    expect(clearArgs).toEqual([[entityType, entityId]]);

    // The provider cache entry the read wrote is gone
    expect(refetched).toBe(1);
  });
});
