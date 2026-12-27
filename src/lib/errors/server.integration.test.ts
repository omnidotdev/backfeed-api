/**
 * The server itself, started as it runs, against a database that has none of
 * its tables (requires DATABASE_URL, whose server it borrows): a route's failed
 * query answers the generic message, and, with the real rate limiter, still
 * uses no slot
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const SERVICE_KEY = "test-service-key";

/** The default database of the test server, which nothing is migrated into */
const emptyDatabaseUrl = () => {
  const url = new URL(process.env.DATABASE_URL as string);
  url.pathname = "/postgres";
  return url.toString();
};

let server: Bun.Subprocess<"ignore", "pipe", "pipe">;
let log = "";
let baseUrl: string;

const collect = async (stream: ReadableStream<Uint8Array>) => {
  const decoder = new TextDecoder();
  for await (const chunk of stream) log += decoder.decode(chunk);
};

beforeAll(async () => {
  server = Bun.spawn([process.execPath, "src/server.ts"], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "test",
      DATABASE_URL: emptyDatabaseUrl(),
      PORT: "0",
      CORS_ALLOWED_ORIGINS: "https://backfeed.test",
      GRAPHQL_MAX_COMPLEXITY_COST: "1000",
      AUTHZ_SERVICE_KEY: SERVICE_KEY,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  void collect(server.stdout);
  void collect(server.stderr);

  for (;;) {
    const url = /server running at (http\S+)/.exec(log)?.[1];
    if (url) {
      baseUrl = url;
      return;
    }
    if (server.exitCode !== null) throw new Error(`Server exited: ${log}`);
    await Bun.sleep(50);
  }
}, 60_000);

afterAll(async () => {
  server.kill();
  await server.exited;
});

const exportTuples = (key: string) =>
  fetch(`${baseUrl}/authz/tuples`, { headers: { "x-service-key": key } });

describe("the Backfeed server", () => {
  test("answers a failed query with the generic message", async () => {
    const response = await exportTuples(SERVICE_KEY);

    expect({ status: response.status, body: await response.text() }).toEqual({
      status: 500,
      body: '{"error":"An error occurred"}',
    });
    expect(log).toContain("[Error] GET /authz/tuples: Error (cause=42P01)");
  });

  test("gives a failed request's rate limit slot back", async () => {
    const remaining = async (key: string) => {
      const response = await exportTuples(key);
      await response.text();
      return Number(response.headers.get("ratelimit-remaining"));
    };

    const before = await remaining("wrong");
    for (let i = 0; i < 3; i++) await remaining(SERVICE_KEY);

    // One less for the refusal itself, which is counted, and none for the rest
    expect(await remaining("wrong")).toBe(before - 1);
  });
});
