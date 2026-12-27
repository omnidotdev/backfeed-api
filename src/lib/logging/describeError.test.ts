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

  test("is empty when the message cannot be told apart", () => {
    const error = new Error(`first\n    at ${PRIVATE} (a.ts:1:1)`);
    const { stack } = error;

    for (const message of ["changed", "first", ""])
      expect(
        stackFrames(Object.assign(new Error(message), { stack, message })),
      ).toEqual(message === "first" ? expect.any(Array) : []);
    expect(stackFrames("not an error")).toEqual([]);
  });

  test("is capped in number and length", () => {
    const error = new Error("m");
    error.stack = `Error: m\n${`    at ${"f".repeat(1000)}\n`.repeat(50)}`;
    const frames = stackFrames(error);

    expect(frames).toHaveLength(15);
    expect(Math.max(...frames.map((frame) => frame.length))).toBe(300);
  });
});
