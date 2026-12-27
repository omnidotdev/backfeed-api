import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { Elysia, t } from "elysia";
import errorHandler from "lib/errors/errorHandler";

import { refundingRateLimit } from "./refundingRateLimit";

/**
 * The real limiter behind the real error handler, on a listening server: a
 * failed request gives back the slot it took, and nothing else does
 */

const MAX = 3;
const WINDOW_MS = 400;

const settings = {
  max: MAX,
  generator: (request: Request) => request.headers.get("x-client") ?? "none",
};

/** Mounted as server.ts mounts them */
const createApp = (duration: number) =>
  new Elysia()
    .use(errorHandler)
    .use(refundingRateLimit({ ...settings, duration }))
    .get("/fine", () => "ok")
    .get("/fails", () => {
      throw new Error("private detail");
    })
    .get("/fails-late", async () => {
      await Bun.sleep(WINDOW_MS + 100);
      throw new Error("private detail");
    })
    .get("/refused", ({ status }) => {
      throw status(409, "Refused");
    })
    .post("/validated", () => "ok", { body: t.Object({ a: t.String() }) });

const app = createApp(60_000);
const briefApp = createApp(WINDOW_MS);

beforeAll(() => {
  app.listen(0);
  briefApp.listen(0);
});

afterAll(async () => {
  await app.stop(true);
  await briefApp.stop(true);
});

/** Calls from one client of its own */
const client = (target = app) => {
  const id = crypto.randomUUID();

  const send = (path: string, init?: RequestInit) =>
    fetch(new URL(path, target.server?.url), {
      ...init,
      headers: { "x-client": id, "content-type": "application/json" },
    });
  const statuses = async (times: number, path: string, init?: RequestInit) => {
    const answers: number[] = [];
    for (let i = 0; i < times; i++)
      answers.push((await send(path, init)).status);
    return answers;
  };

  return { send, statuses };
};

const all = (times: number, status: number) => Array(times).fill(status);

/** What a client that used no slot gets */
const FULL_LIMIT = [...all(MAX, 200), 429];

describe("the rate limit", () => {
  test("stops a client past it, and no other", async () => {
    expect(await client().statuses(MAX + 1, "/fine")).toEqual(FULL_LIMIT);
    expect(await client().statuses(1, "/fine")).toEqual([200]);
  });

  test.each([
    ["/fails", 500],
    ["/refused", 409],
  ])("is not used up by requests to %s", async (path, status) => {
    const { statuses } = client();

    expect(await statuses(MAX + 2, path)).toEqual(all(MAX + 2, status));
    expect(await statuses(MAX + 1, "/fine")).toEqual(FULL_LIMIT);
  });

  test("gains nothing from requests that fail before they are counted", async () => {
    const { statuses } = client();
    await statuses(1, "/fine");

    expect(await statuses(5, "/no-such-route")).toEqual(all(5, 404));
    expect(
      await statuses(5, "/validated", { method: "POST", body: "{}" }),
    ).toEqual(all(5, 422));
    expect(await statuses(MAX, "/fine")).toEqual([...all(MAX - 1, 200), 429]);
  });

  test("gains nothing from a request that fails in a later window", async () => {
    const { send, statuses } = client(briefApp);

    const late = send("/fails-late");
    await Bun.sleep(WINDOW_MS + 10);
    // Fill the next window before the request from the last one fails
    expect(await statuses(MAX, "/fine")).toEqual(all(MAX, 200));
    expect((await late).status).toBe(500);

    expect(await statuses(1, "/fine")).toEqual([429]);
  });
});
