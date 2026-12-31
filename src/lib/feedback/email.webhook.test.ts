import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHmac } from "node:crypto";

import * as env from "lib/config/env.config";

const SECRET = "test-secret";
const DOMAIN = "inbound.backfeed.omni.dev";

const realEnv = { ...env };
const ingested: unknown[] = [];
let realIngest: typeof import("./emailIngest");

describe("email webhook", () => {
  let handle: (request: Request) => Promise<Response>;

  beforeAll(async () => {
    mock.module("lib/config/env.config", () => ({
      ...realEnv,
      HERALD_WEBHOOK_SECRET: SECRET,
      INBOUND_EMAIL_DOMAIN: DOMAIN,
      isEmailIngestionEnabled: true,
    }));
    realIngest = { ...(await import("./emailIngest")) };
    mock.module("./emailIngest", () => ({
      ...realIngest,
      ingestEmail: async (_db: unknown, params: unknown) => {
        ingested.push(params);
        return { status: "ingested", signalId: "signal-1" };
      },
    }));
    const { default: emailWebhook } = await import("./email.webhook");
    handle = (request) => emailWebhook.handle(request);
  });

  // Module mocks outlive the file that sets them
  afterAll(() => {
    mock.module("./emailIngest", () => realIngest);
    mock.module("lib/config/env.config", () => realEnv);
  });

  const post = (payload: Record<string, unknown>, secret = SECRET) => {
    const body = JSON.stringify(payload);
    return handle(
      new Request("http://localhost/webhooks/email", {
        method: "POST",
        headers: {
          "x-herald-signature": createHmac("sha256", secret)
            .update(body)
            .digest("hex"),
        },
        body,
      }),
    );
  };

  const message = {
    to: `key@${DOMAIN}`,
    from: "pat@example.com",
    subject: "Out of office",
    text: "Back on Monday",
    messageId: "<1@example.com>",
  };

  test("saves an email a person wrote", async () => {
    const response = await post({ ...message, automatic: false });

    expect(await response.json()).toMatchObject({ status: "ingested" });
    expect(ingested).toHaveLength(1);
  });

  test("accepts an automatic email without saving it", async () => {
    const response = await post({ ...message, automatic: true });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      received: true,
      status: "ignored",
    });
    expect(ingested).toHaveLength(1);
  });

  test("refuses a wrong signature", async () => {
    const response = await post(message, "other");

    expect(response.status).toBe(401);
  });
});
