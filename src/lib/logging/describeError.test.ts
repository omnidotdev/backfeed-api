import { describe, expect, test } from "bun:test";

import describeError, { stackFrames } from "./describeError";

const PRIVATE = "private@example.com";

describe("describeError", () => {
  test("names the error, its identifiers and its cause's code", () => {
    const error = Object.assign(new TypeError(PRIVATE), {
      type: "invalid_request_error",
      code: "ECONNRESET",
      statusCode: 400,
      requestId: "req_1a2B",
      cause: Object.assign(new Error(PRIVATE), { code: "57P01" }),
    });

    expect(describeError(error)).toBe(
      "TypeError (type=invalid_request_error, code=ECONNRESET, statusCode=400, requestId=req_1a2B, cause=57P01)",
    );
  });

  test.each([
    PRIVATE,
    "sk_live_4f9a8b7c",
    "a-lowercase-word",
    "E".repeat(200),
    12345,
    { nested: PRIVATE },
  ])("leaves out a field that is %p", (value) => {
    const error = Object.assign(new Error(PRIVATE), {
      type: value,
      code: value,
      statusCode: value,
      requestId: value,
      cause: { code: value },
    });

    expect(describeError(error)).toBe("Error");
  });

  test.each([PRIVATE, `Error: ${PRIVATE}`, "N".repeat(200)])(
    "leaves out a name that is %p",
    (name) => {
      expect(describeError(Object.assign(new Error(), { name }))).toBe("Error");
    },
  );

  test.each([
    ["statusCode", { statusCode: 401, status: 500 }],
    ["status", { status: 401 }],
    ["$metadata.httpStatusCode", { $metadata: { httpStatusCode: 401 } }],
    ["response.status", { response: { status: 401 } }],
  ])("reads the HTTP status from %s", (_, fields) => {
    expect(describeError(Object.assign(new Error(PRIVATE), fields))).toBe(
      "Error (statusCode=401)",
    );
  });

  test.each([
    { status: "401" },
    { status: PRIVATE },
    { $metadata: { httpStatusCode: "401" } },
    { response: { status: PRIVATE } },
    { $metadata: null, response: null },
  ])("leaves out a status that is not a number: %p", (fields) => {
    expect(describeError(Object.assign(new Error(PRIVATE), fields))).toBe(
      "Error",
    );
  });

  test("survives fields that throw when read", () => {
    const error = new Error(PRIVATE);
    for (const field of [
      "name",
      "message",
      "stack",
      "type",
      "code",
      "statusCode",
      "status",
      "$metadata",
      "response",
      "requestId",
      "cause",
    ])
      Object.defineProperty(error, field, {
        get: () => {
          throw new Error(PRIVATE);
        },
      });

    expect(describeError(error)).toBe("Error");
    expect(stackFrames(error)).toEqual([]);
  });

  test("says nothing of a value that is not an error", () => {
    expect(describeError(PRIVATE)).toBe("unknown error");
  });
});

describe("stackFrames", () => {
  test("keeps the frames, never the message, whatever its lines look like", () => {
    const error = new Error(`first\n    at ${PRIVATE} (a.ts:1:1)\nlast`);
    const frames = stackFrames(error);

    expect(frames[0]).toContain("describeError.test.ts");
    expect(frames.join("\n")).not.toContain(PRIVATE);
  });

  test("reads every form a runtime frame takes", () => {
    const frames = [
      "    at <anonymous> (/app/src/a.ts:1:2)",
      "    at async handle (file:///app/node_modules/@scope/b/index.js:3:4)",
      "    at new Pool (/app/c.js:5:6)",
      "    at map (native:1:11)",
      "    at processTicksAndRejections (native:7:39)",
      "    at parse (unknown)",
      "    at <parse> (:0)",
      "    at /app/d.ts:7:8",
    ];
    const error = new Error("m");
    error.stack = ["Error: m", ...frames].join("\n");

    expect(stackFrames(error)).toEqual(frames);
  });

  test("is empty when the message cannot be told apart", () => {
    // Each changes the message after the stack was read
    for (const [original, message] of [
      ["original", "changed"],
      ["original", ""],
      [`first\n    at ${PRIVATE} (a.ts:1:1)`, "first"],
      [`first\n${PRIVATE}`, "first"],
    ] as const) {
      const error = new Error(original);
      expect(error.stack).toContain(original);
      error.message = message;

      expect(stackFrames(error)).toEqual([]);
    }
    expect(stackFrames("not an error")).toEqual([]);
  });

  test("is capped in number and length", () => {
    const error = new Error("m");
    error.stack = `Error: m\n${`    at ${"f".repeat(1000)} (/a.ts:1:1)\n`.repeat(50)}`;
    const frames = stackFrames(error);

    expect(frames).toHaveLength(15);
    expect(Math.max(...frames.map((frame) => frame.length))).toBe(300);
  });
});
