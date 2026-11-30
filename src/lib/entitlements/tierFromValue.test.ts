import { describe, expect, it } from "bun:test";

import { tierFromValue } from "./index";

describe("tierFromValue", () => {
  it("reads a known string tier", () => {
    expect(tierFromValue("pro")).toBe("pro");
    expect(tierFromValue("team")).toBe("team");
  });

  it("treats numeric, boolean and absent values as the free tier", () => {
    expect(tierFromValue(1)).toBe("free");
    expect(tierFromValue(0)).toBe("free");
    expect(tierFromValue(true)).toBe("free");
    expect(tierFromValue(null)).toBe("free");
    expect(tierFromValue(undefined)).toBe("free");
  });

  it("treats an unknown tier name as the free tier", () => {
    expect(tierFromValue("platinum")).toBe("free");
    expect(tierFromValue("")).toBe("free");
  });
});
