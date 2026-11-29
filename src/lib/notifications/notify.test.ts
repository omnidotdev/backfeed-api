import { describe, expect, test } from "bun:test";

import {
  buildPostUrl,
  buildSettingsUrl,
  buildStatusChangeEmail,
} from "./notify";

describe("buildStatusChangeEmail", () => {
  test("subject carries the key, status, and title", () => {
    const { subject } = buildStatusChangeEmail({
      key: "API-42",
      title: "Dark mode",
      statusName: "Planned",
      note: null,
    });
    expect(subject).toBe("API-42 is now Planned: Dark mode");
  });

  test("body includes the note when present", () => {
    const { body } = buildStatusChangeEmail({
      key: "API-42",
      title: "Dark mode",
      statusName: "Shipped",
      note: "Out in v2.1",
    });
    expect(body).toContain('"Dark mode" (API-42) moved to Shipped.');
    expect(body).toContain("Out in v2.1");
    expect(body).toContain("reported or upvoted");
  });

  test("body omits the note line when there is none", () => {
    const withNote = buildStatusChangeEmail({
      key: "#7",
      title: "Bug",
      statusName: "Closed",
      note: "details",
    }).body;
    const withoutNote = buildStatusChangeEmail({
      key: "#7",
      title: "Bug",
      statusName: "Closed",
      note: null,
    }).body;

    expect(withoutNote.split("\n").length).toBeLessThan(
      withNote.split("\n").length,
    );
  });
});

describe("status-change email links", () => {
  test("body writes out the post and settings links", () => {
    const postUrl = "https://backfeed.omni.dev/@acme/web/API-42";
    const settingsUrl = buildSettingsUrl("8a1f");
    const { body } = buildStatusChangeEmail({
      key: "API-42",
      title: "Dark mode",
      statusName: "Planned",
      note: null,
      postUrl,
      settingsUrl,
    });
    expect(body).toContain(`View it: ${postUrl}`);
    expect(body).toContain(
      "turn off status updates in your account settings: https://backfeed.omni.dev/profile/8a1f/account",
    );
  });

  test("body leaves links out when they are unknown", () => {
    const { body } = buildStatusChangeEmail({
      key: "#7",
      title: "Bug",
      statusName: "Closed",
      note: null,
    });
    expect(body).not.toContain("http");
  });

  test("post URL mirrors the app route", () => {
    expect(
      buildPostUrl({
        workspaceSlug: "acme",
        projectSlug: "web",
        prefix: "API",
        number: 42,
      }),
    ).toBe("https://backfeed.omni.dev/@acme/web/API-42");
    expect(
      buildPostUrl({
        workspaceSlug: "acme",
        projectSlug: "web",
        prefix: null,
        number: 7,
      }),
    ).toBe("https://backfeed.omni.dev/@acme/web/7");
    expect(
      buildPostUrl({
        workspaceSlug: null,
        projectSlug: "web",
        prefix: "API",
        number: 7,
      }),
    ).toBeNull();
  });
});
