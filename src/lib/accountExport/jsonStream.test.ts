import { describe, expect, test } from "bun:test";

import { checkExportAuth, isUuid } from "./auth";
import { isoTimestamp, jsonStream, paged, serializeJson } from "./jsonStream";

const text = async (stream: ReadableStream<Uint8Array>) =>
  new Response(stream).text();

const collect = async (value: unknown) => {
  let out = "";
  for await (const piece of serializeJson(value)) out += piece;
  return out;
};

describe("checkExportAuth", () => {
  test("refuses every caller when no key is configured", () => {
    expect(checkExportAuth("Bearer anything", undefined)).toBe("unconfigured");
    expect(checkExportAuth("Bearer anything", "   ")).toBe("unconfigured");
  });

  test("accepts only the configured key as a bearer token", () => {
    expect(checkExportAuth("Bearer s3cret-key", "s3cret-key")).toBe("ok");
    expect(checkExportAuth(undefined, "s3cret-key")).toBe("unauthorized");
    expect(checkExportAuth("", "s3cret-key")).toBe("unauthorized");
    expect(checkExportAuth("Bearer wrong", "s3cret-key")).toBe("unauthorized");
    expect(checkExportAuth("Bearer s3cret-key-", "s3cret-key")).toBe(
      "unauthorized",
    );
    expect(checkExportAuth("Basic s3cret-key", "s3cret-key")).toBe(
      "unauthorized",
    );
    expect(checkExportAuth("s3cret-key", "s3cret-key")).toBe("unauthorized");
  });

  test("never accepts a user's own credentials", () => {
    const sessionToken = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";
    expect(checkExportAuth(`Bearer ${sessionToken}`, "s3cret-key")).toBe(
      "unauthorized",
    );
    expect(checkExportAuth("Bearer bf_api_abc123", "s3cret-key")).toBe(
      "unauthorized",
    );
  });
});

describe("isUuid", () => {
  test("accepts UUIDs only", () => {
    expect(isUuid("5b0c3b0e-8f1a-4c39-9a57-0b1d2c3e4f50")).toBe(true);
    expect(isUuid("not-a-uuid")).toBe(false);
    expect(isUuid("5b0c3b0e-8f1a-4c39-9a57-0b1d2c3e4f50; drop")).toBe(false);
  });
});

describe("isoTimestamp", () => {
  test("normalizes Postgres text and dates to ISO 8601", () => {
    expect(isoTimestamp("2026-01-02 03:04:05.123456+00")).toBe(
      "2026-01-02T03:04:05.123Z",
    );
    expect(isoTimestamp("2026-01-02 03:04:05+02")).toBe(
      "2026-01-02T01:04:05.000Z",
    );
    expect(isoTimestamp(new Date("2026-01-02T03:04:05Z"))).toBe(
      "2026-01-02T03:04:05.000Z",
    );
    expect(isoTimestamp(null)).toBeNull();
    expect(isoTimestamp("garbage")).toBeNull();
  });
});

describe("serializeJson", () => {
  test("writes lazy parts in place, matching JSON.stringify", async () => {
    async function* items() {
      yield { a: 1 };
      yield "two";
    }

    const out = await collect({
      plain: [1, "x", null, true],
      lazy: () => ({ nested: async () => [1, 2] }),
      stream: items(),
      empty: (async function* () {})(),
      skipped: undefined,
      quoted: 'a "quote" and  ',
    });

    expect(JSON.parse(out)).toEqual({
      plain: [1, "x", null, true],
      lazy: { nested: [1, 2] },
      stream: [{ a: 1 }, "two"],
      empty: [],
      quoted: 'a "quote" and  ',
    });
  });

  test("does not read a lazy part before the writer reaches it", async () => {
    const read: string[] = [];
    const pieces = serializeJson({
      first: () => {
        read.push("first");
        return 1;
      },
      second: () => {
        read.push("second");
        return 2;
      },
    });

    await pieces.next(); // "{"
    expect(read).toEqual([]);
    await pieces.next(); // key
    await pieces.next(); // first value
    expect(read).toEqual(["first"]);
  });
});

describe("paged", () => {
  test("reads page by page until a short page", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: `id-${i}` }));
    const cursors: Array<string | undefined> = [];

    const out: string[] = [];
    for await (const id of paged(
      async (cursor, limit) => {
        cursors.push(cursor);
        const start = cursor ? rows.findIndex((r) => r.id === cursor) + 1 : 0;
        return rows.slice(start, start + limit);
      },
      (row) => row.id,
      (row) => row.id,
      2,
    )) {
      out.push(id);
    }

    expect(out).toEqual(rows.map((r) => r.id));
    expect(cursors).toEqual([undefined, "id-1", "id-3"]);
  });

  test("stops after an exactly full last page", async () => {
    let calls = 0;
    const out: number[] = [];
    for await (const n of paged(
      async (cursor) => {
        calls++;
        return cursor ? [] : [{ id: "a" }, { id: "b" }];
      },
      (row) => row.id,
      () => 1,
      2,
    )) {
      out.push(n);
    }
    expect(out).toEqual([1, 1]);
    expect(calls).toBe(2);
  });
});

describe("jsonStream", () => {
  test("streams valid JSON across many pages and chunks", async () => {
    const total = 5_000;
    const document = {
      product: "Backfeed",
      items: paged(
        async (cursor, limit) => {
          const start = cursor ? Number(cursor) + 1 : 0;
          return Array.from(
            { length: Math.max(0, Math.min(limit, total - start)) },
            (_, i) => ({ n: start + i, body: "x".repeat(40) }),
          );
        },
        (row) => String(row.n),
        (row) => row,
        100,
      ),
    };

    let chunks = 0;
    const reader = jsonStream(document, () => {}).getReader();
    let body = "";
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks++;
      body += decoder.decode(value, { stream: true });
    }

    expect(chunks).toBeGreaterThan(1);
    const parsed = JSON.parse(body);
    expect(parsed.items).toHaveLength(total);
    expect(parsed.items.at(-1).n).toBe(total - 1);
  });

  test("errors the stream (never a truncated document) on a failure", async () => {
    const logged: unknown[] = [];
    const document = {
      items: (async function* () {
        yield 1;
        throw new Error("connection lost");
      })(),
    };

    await expect(
      text(jsonStream(document, (error) => logged.push(error))),
    ).rejects.toThrow("Account export failed");
    expect(logged).toHaveLength(1);
  });
});
