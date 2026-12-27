import { afterEach, expect, mock, spyOn, test } from "bun:test";

afterEach(() => {
  mock.restore();
});

test("an idle connection's error is logged without its message", async () => {
  // A fresh copy, past any mock of the module another file left
  const { pgPool } = await import(`./pool.ts?${"idle"}`);
  const warn = spyOn(console, "warn").mockImplementation(() => {});

  pgPool.emit(
    "error",
    Object.assign(new Error("private@example.com, secret-token"), {
      code: "57P01",
    }),
  );

  expect(warn.mock.calls.flat().join(" ")).toBe(
    "pg pool idle client error: Error (code=57P01)",
  );
});
