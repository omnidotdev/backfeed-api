import { describe, expect, test } from "bun:test";

import { imageRefusal } from "lib/moderation/image";

describe("imageRefusal", () => {
  test("refuses a blocked image with the shared code and message", () => {
    expect(imageRefusal({ verdict: "block" })).toEqual({
      ok: false,
      status: 422,
      code: "content_refused",
      error:
        "This image didn't pass Omni's content check. Try a different image. If you think this is a mistake, contact support@omni.dev.",
    });
  });

  test("never names a category, score or case id", () => {
    const refusal = imageRefusal({
      verdict: "block",
      categories: [{ category: "nudity", score: 0.99 }],
      caseId: "case_123",
    });

    expect(refusal?.error).not.toMatch(/nudity|0\.99|case_123|See Less/);
  });

  test("allows images that are not blocked", () => {
    expect(imageRefusal({ verdict: "allow" })).toBeNull();
    expect(imageRefusal({ verdict: "review" })).toBeNull();
  });
});
