import { describe, expect, test } from "bun:test";

import { visibleEmail } from "./UserEmail.plugin";

describe("visibleEmail", () => {
  test("shows a person their own email", () => {
    expect(visibleEmail("u1", "me@example.com", { id: "u1" })).toBe(
      "me@example.com",
    );
  });

  test("hides another person's email", () => {
    expect(visibleEmail("u2", "them@example.com", { id: "u1" })).toBeNull();
  });

  test("hides every email from a caller without a token", () => {
    expect(visibleEmail("u1", "me@example.com", null)).toBeNull();
    expect(visibleEmail("u1", "me@example.com", undefined)).toBeNull();
  });
});
