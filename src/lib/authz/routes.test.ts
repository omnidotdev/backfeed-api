import { describe, expect, test } from "bun:test";

import { createAuthzRoutes } from "./routes";

const KEY = "test-authz-service-key";

const tuple = {
  user: "organization:o1",
  relation: "organization",
  object: "project:p1",
};

/** The routes over a fixed tuple export, recording whether it was read */
const routes = (serviceKey: string | undefined) => {
  const reads = { count: 0 };
  const app = createAuthzRoutes({
    serviceKey,
    exportTuples: async () => {
      reads.count++;
      return [tuple];
    },
  });
  return { app, reads };
};

const get = (app: ReturnType<typeof routes>["app"], key?: string) =>
  app.handle(
    new Request("http://backfeed.test/authz/tuples", {
      headers: key === undefined ? {} : { "x-service-key": key },
    }),
  );

/**
 * The tuple export lists every project and the workspace that owns it,
 * private ones included. It answered anyone; it now takes the service key
 * Warden and Backfeed share (`AUTHZ_SERVICE_KEY`), and refuses everyone when
 * none is configured
 */
describe("GET /authz/tuples", () => {
  test("is refused without the service key", async () => {
    const { app, reads } = routes(KEY);
    const response = await get(app);

    expect(response.status).toBe(401);
    expect(reads.count).toBe(0);
  });

  test("is refused with the wrong key", async () => {
    const { app, reads } = routes(KEY);
    const response = await get(app, `${KEY}-wrong`);

    expect(response.status).toBe(401);
    expect(reads.count).toBe(0);
  });

  test("is refused for everyone when no key is configured", async () => {
    for (const serviceKey of [undefined, "", "  "]) {
      const { app, reads } = routes(serviceKey);

      expect((await get(app)).status).toBe(401);
      expect((await get(app, "")).status).toBe(401);
      expect(reads.count).toBe(0);
    }
  });

  test("returns the tuples with the service key", async () => {
    const { app } = routes(KEY);
    const response = await get(app, KEY);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { tuples: unknown[] };
    expect(body.tuples).toEqual([tuple]);
  });
});
