import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { createHmac, randomUUID } from "node:crypto";

/**
 * Every route answers an unexpected failure with the same generic message, and
 * logs only the route's pattern and the error's name and code. The routes and
 * their queries are the real ones, made to fail at the database driver (no
 * database needed)
 */

const SERVICE_KEY = "test-service-key";
const WEBHOOK_SECRET = "test-webhook-secret";
const ORIGIN = "https://backfeed.test";
const DRIVER_MESSAGE = "terminating connection due to administrator command";
const PRIVATE_DETAIL = "private detail";

const realEnvConfig = { ...(await import("lib/config/env.config")) };
const env = {
  ...realEnvConfig,
  AUTH_WEBHOOK_SECRET: WEBHOOK_SECRET,
  BILLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
  HERALD_WEBHOOK_SECRET: WEBHOOK_SECRET,
  INBOUND_EMAIL_DOMAIN: "in.backfeed.test",
  hasBilling: true,
  isEmailIngestionEnabled: true,
  protectRoutes: false,
};
mock.module("lib/config/env.config", () => env);

const { cors } = await import("@elysiajs/cors");
const { yoga } = await import("@elysiajs/graphql-yoga");
const { Elysia, redirect, t } = await import("elysia");
const { GraphQLError } = await import("graphql");
const { createSchema } = await import("graphql-yoga");
const { createAccountExportRoutes } = await import(
  "lib/accountExport/accountExport.route"
);
const { createAuthzRoutes } = await import("lib/authz/routes");
const { dbPool } = await import("lib/db/db");
const { pgPool } = await import("lib/db/pool");
const { default: entitlementsWebhook } = await import(
  "lib/entitlements/webhooks"
);
const { default: errorHandler } = await import("lib/errors/errorHandler");
const { default: emailWebhook } = await import("lib/feedback/email.webhook");
const { default: idpWebhook } = await import("lib/idp/webhooks");
const { default: attachmentServeRoutes } = await import(
  "lib/media/serve.route"
);
const { default: attachmentUploadRoutes } = await import(
  "lib/media/upload.route"
);
const { createRateLimit } = await import("lib/middleware/rateLimit");

/** Routes that fail, or answer on purpose, in ways of their own */
const probeRoutes = new Elysia({ prefix: "/probe" })
  .get("/upstream", () => {
    // Carries the upstream's status, which is not the caller's
    throw Object.assign(new Error(PRIVATE_DETAIL), {
      status: 401,
      type: "api_error",
      code: PRIVATE_DETAIL,
      statusCode: 401,
      requestId: "req_1",
    });
  })
  .get("/status-set", ({ set }) => {
    set.status = 403;
    throw new Error(PRIVATE_DETAIL);
  })
  .get("/not-an-error", () => {
    throw PRIVATE_DETAIL;
  })
  .get("/status", ({ status }) => {
    throw status(418, "Teapot");
  })
  .get("/redirect", () => redirect("/elsewhere"))
  .get("/thrown-redirect", () => {
    throw redirect("/elsewhere");
  })
  .post("/validated", () => "ok", { body: t.Object({ a: t.String() }) })
  .post("/image", () => "ok", {
    body: t.Object({ file: t.File({ type: "image/png" }) }),
  });

// Mounted as server.ts mounts them
const app = new Elysia()
  .use(errorHandler)
  .use(createRateLimit({ max: 1000, generator: () => "203.0.113.7" }))
  .use(cors({ origin: [ORIGIN] }))
  .use(createAuthzRoutes({ serviceKey: SERVICE_KEY }))
  .use(createAccountExportRoutes({ serviceKey: () => SERVICE_KEY, db: dbPool }))
  .use(entitlementsWebhook)
  .use(idpWebhook)
  .use(emailWebhook)
  .use(attachmentUploadRoutes)
  .use(attachmentServeRoutes)
  .use(
    yoga({
      schema: createSchema({
        typeDefs: "type Query { refused: String }",
        resolvers: {
          Query: {
            refused: () => {
              throw new GraphQLError("Not allowed");
            },
          },
        },
      }),
    }),
  )
  .use(probeRoutes);

const call = (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const isForm = body instanceof FormData;

  return app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        "x-service-key": SERVICE_KEY,
        ...(body !== undefined &&
          !isForm && { "content-type": "application/json" }),
        ...headers,
      },
      ...(body !== undefined && {
        body: isForm || typeof body === "string" ? body : JSON.stringify(body),
      }),
    }),
  );
};

const sign = (body: string) =>
  createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");

const GENERIC = JSON.stringify({ error: "An error occurred" });

let consoleError: ReturnType<typeof spyOn>;
let query: ReturnType<typeof spyOn> | undefined;

/** Fail every query at the driver, as a lost connection does */
const failQueries = () => {
  query = spyOn(pgPool, "query").mockImplementation((() =>
    Promise.reject(
      Object.assign(new Error(DRIVER_MESSAGE), { code: "57P01" }),
    )) as never);
};

/** The one log line's first line, its frames checked to be frames only */
const loggedSummary = () => {
  expect(consoleError).toHaveBeenCalledTimes(1);
  const [summary, ...frames] = String(consoleError.mock.calls[0]?.[0]).split(
    "\n",
  );
  for (const frame of frames) expect(frame).toMatch(/^\s+at \S/);

  return { summary, framed: frames.length > 0 };
};

beforeEach(() => {
  mock.module("lib/config/env.config", () => env);
  consoleError = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  query?.mockRestore();
  query = undefined;
});

afterAll(() => {
  mock.module("lib/config/env.config", () => realEnvConfig);
});

describe("an unexpected error", () => {
  test("a database failure is a generic 500", async () => {
    failQueries();

    const response = await call("GET", "/authz/tuples");

    expect({ status: response.status, body: await response.text() }).toEqual({
      status: 500,
      body: GENERIC,
    });
    // Still readable by the app's origin
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);

    // The route's pattern and the error's name and code, never its message
    expect(loggedSummary()).toEqual({
      summary: "[Error] GET /authz/tuples: Error (cause=57P01)",
      framed: true,
    });
  });

  test.each([
    [
      "/probe/upstream",
      "Error (type=api_error, statusCode=401, requestId=req_1)",
      true,
    ],
    ["/probe/status-set", "Error", true],
    ["/probe/not-an-error", "unknown error", false],
  ])("%s is a generic 500", async (path, described, framed) => {
    const response = await call("GET", path);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe(GENERIC);
    expect(loggedSummary()).toEqual({
      summary: `[Error] GET ${path}: ${described}`,
      framed,
    });
  });
});

describe("intended answers are unchanged", () => {
  const textFile = () => {
    const form = new FormData();
    form.append("file", new File(["a"], "a.html", { type: "text/html" }));
    return form;
  };

  test.each([
    [401, '{"error":"Unauthorized"}', "GET", "/authz/tuples", undefined, "x"],
    [401, '{"error":"Unauthorized"}', "GET", `/account-export/${randomUUID()}`],
    [
      404,
      '{"error":"Attachment serving not configured"}',
      "GET",
      "/api/attachments/file/a.png",
    ],
    [418, "Teapot", "GET", "/probe/status"],
    [400, "Bad Request", "POST", "/probe/validated", "{"],
    [404, "NOT_FOUND", "GET", "/no-such-route"],
  ] as [number, string, string, string, string?, string?][])(
    "%d %s from %s %s",
    async (status, text, method, path, body, serviceKey) => {
      const response = await call(
        method,
        path,
        body,
        serviceKey ? { "x-service-key": serviceKey } : undefined,
      );

      expect({ status: response.status, body: await response.text() }).toEqual({
        status,
        body: text,
      });
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  test("a file type that is not accepted is still a 415", async () => {
    const response = await call("POST", "/api/attachments/upload", textFile());

    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  });

  test.each(["/probe/redirect", "/probe/thrown-redirect"])(
    "%s still redirects",
    async (path) => {
      const response = await call("GET", path);

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/elsewhere");
    },
  );

  test("a body that does not match is still a 422 naming the problem", async () => {
    const response = await call("POST", "/probe/validated", {});

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: "validation",
      on: "body",
    });
  });

  test("a file whose content is not its type is still a 422", async () => {
    const form = new FormData();
    form.append("file", new File(["text"], "a.png", { type: "image/png" }));

    const response = await call("POST", "/probe/image", form);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: "validation",
      on: "body",
    });
    expect(consoleError).not.toHaveBeenCalled();
  });

  test("a GraphQL error is still answered by GraphQL", async () => {
    const response = await call("POST", "/graphql", { query: "{ refused }" });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { refused: null },
      errors: [{ message: "Not allowed" }],
    });
  });

  test("a failed account export keeps its own message", async () => {
    failQueries();

    const response = await call(
      "GET",
      `/account-export/${randomUUID()}`,
      undefined,
      { authorization: `Bearer ${SERVICE_KEY}` },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Account data is unavailable, try again later",
    });
  });
});

describe("webhook statuses are unchanged", () => {
  test.each([
    ["/webhooks/idp", "x-idp-signature", { AUTH_WEBHOOK_SECRET: undefined }],
    [
      "/webhooks/entitlements",
      "x-billing-signature",
      { BILLING_WEBHOOK_SECRET: undefined },
    ],
    [
      "/webhooks/email",
      "x-herald-signature",
      { isEmailIngestionEnabled: false },
    ],
  ])("%s", async (path, header, unconfigured) => {
    // Routed nowhere, so a verified delivery is acknowledged without a query
    const body = JSON.stringify({ to: "nobody@elsewhere.test", from: "a@b.c" });
    const deliver = async (signature?: string) => {
      const headers = signature ? { [header]: signature } : undefined;
      return (await call("POST", path, body, headers)).status;
    };

    expect(await deliver()).toBe(401);
    expect(await deliver(sign("other"))).toBe(401);
    expect(await deliver(sign(body))).toBe(200);

    mock.module("lib/config/env.config", () => ({ ...env, ...unconfigured }));
    expect(await deliver(sign(body))).toBe(503);
  });

  test("a signed entitlement delivery that does not parse is still a 400", async () => {
    const response = await call("POST", "/webhooks/entitlements", "{", {
      "x-billing-signature": sign("{"),
    });

    expect(response.status).toBe(400);
  });
});
