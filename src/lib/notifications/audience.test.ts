import { describe, expect, mock, test } from "bun:test";

import { checkWorkspaceMembers, keepPostAudience } from "./audience";

import type { PermissionCheck } from "@omnidotdev/providers";
import type { MembershipCheck } from "./audience";

const ORG = "org-1";

const people = [
  { id: "a", identityProviderId: "idp-a" },
  { id: "b", identityProviderId: "idp-b" },
  { id: "c", identityProviderId: "idp-c" },
];

describe("keepPostAudience", () => {
  test("a public project keeps everyone without checking membership", async () => {
    const isMember = mock<MembershipCheck>(async () => new Set());

    const kept = await keepPostAudience(
      { isPublic: true, organizationId: ORG },
      people,
      isMember,
    );

    expect(kept).toEqual(people);
    expect(isMember).not.toHaveBeenCalled();
  });

  test("a private project keeps only current workspace members", async () => {
    const isMember = mock<MembershipCheck>(
      async () => new Set(["idp-a", "idp-c"]),
    );

    const kept = await keepPostAudience(
      { isPublic: false, organizationId: ORG },
      people,
      isMember,
    );

    expect(kept.map((person) => person.id)).toEqual(["a", "c"]);
    expect(isMember).toHaveBeenCalledWith(ORG, ["idp-a", "idp-b", "idp-c"]);
  });

  test("a private project keeps no one when membership cannot be checked", async () => {
    const kept = await keepPostAudience(
      { isPublic: false, organizationId: ORG },
      people,
      async () => {
        throw new Error("AuthZ check failed: 503");
      },
    );

    expect(kept).toEqual([]);
  });

  test("a missing project keeps no one", async () => {
    expect(await keepPostAudience(null, people, async () => new Set())).toEqual(
      [],
    );
  });
});

describe("checkWorkspaceMembers", () => {
  test("refuses to answer when authorization is not configured", async () => {
    await expect(checkWorkspaceMembers(ORG, ["idp-a"], null)).rejects.toThrow(
      "not configured",
    );
  });

  test("asks Warden whether each person is a member of the workspace", async () => {
    const asked: PermissionCheck[] = [];
    const provider = {
      checkPermission: async () => false,
      checkPermissionsBatch: async (checks: PermissionCheck[]) => {
        asked.push(...checks);
        return checks.map((check) => ({
          ...check,
          allowed: check.userId === "idp-b",
        }));
      },
    };

    const members = await checkWorkspaceMembers(
      ORG,
      ["idp-a", "idp-b", "idp-b"],
      provider,
    );

    expect([...members]).toEqual(["idp-b"]);
    expect(asked).toEqual([
      {
        userId: "idp-a",
        resourceType: "organization",
        resourceId: ORG,
        permission: "member",
      },
      {
        userId: "idp-b",
        resourceType: "organization",
        resourceId: ORG,
        permission: "member",
      },
    ]);
  });

  test("counts only a real true as membership", async () => {
    const provider = {
      checkPermission: async (userId: string) =>
        (userId === "idp-a" ? "true" : userId === "idp-b") as boolean,
    };

    const members = await checkWorkspaceMembers(
      ORG,
      ["idp-a", "idp-b"],
      provider,
    );

    expect([...members]).toEqual(["idp-b"]);
  });

  test("splits a large audience into batches", async () => {
    const batchSizes: number[] = [];
    const provider = {
      checkPermission: async () => false,
      checkPermissionsBatch: async (checks: PermissionCheck[]) => {
        batchSizes.push(checks.length);
        return checks.map((check) => ({ ...check, allowed: true }));
      },
    };
    const ids = Array.from({ length: 120 }, (_, i) => `idp-${i}`);

    const members = await checkWorkspaceMembers(ORG, ids, provider);

    expect(members.size).toBe(120);
    expect(batchSizes).toEqual([50, 50, 20]);
  });

  test("a failed Warden call throws so callers fail closed", async () => {
    const provider = {
      checkPermission: async () => false,
      checkPermissionsBatch: async () => {
        throw new Error("AuthZ batch check failed: 503");
      },
    };

    await expect(
      checkWorkspaceMembers(ORG, ["idp-a"], provider),
    ).rejects.toThrow("503");
  });
});
