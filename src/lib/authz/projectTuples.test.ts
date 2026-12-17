import { describe, expect, test } from "bun:test";

import {
  projectTuples,
  projectWorkspaceTuple,
  upgradeLegacyTuples,
} from "./projectTuples";

/**
 * Warden's model has no `organization` relation on `project`: a project links
 * to a workspace, and the workspace to its organization (the workspace id is
 * the organization id). Backfeed wrote `organization:X#organization@project:Y`
 * since January, which OpenFGA refuses, so no project tuple ever landed
 */
describe("projectTuples", () => {
  test("links the project through the workspace to its organization", () => {
    expect(projectTuples("p1", "o1")).toEqual([
      {
        user: "organization:o1",
        relation: "organization",
        object: "workspace:o1",
      },
      { user: "workspace:o1", relation: "workspace", object: "project:p1" },
    ]);
  });

  test("never writes the organization relation on a project", () => {
    for (const tuple of projectTuples("p1", "o1")) {
      expect(
        tuple.object.startsWith("project:") &&
          tuple.relation === "organization",
      ).toBe(false);
    }
  });
});

describe("projectWorkspaceTuple", () => {
  test("is the workspace->project link alone", () => {
    expect(projectWorkspaceTuple("p1", "o1")).toEqual({
      user: "workspace:o1",
      relation: "workspace",
      object: "project:p1",
    });
  });
});

describe("upgradeLegacyTuples", () => {
  const legacy = (project: string, org: string) => ({
    user: `organization:${org}`,
    relation: "organization",
    object: `project:${project}`,
  });

  test("rewrites a queued legacy write to the workspace chain", () => {
    expect(upgradeLegacyTuples("write", [legacy("p1", "o1")])).toEqual(
      projectTuples("p1", "o1"),
    );
  });

  test("writes each organization->workspace link once", () => {
    expect(
      upgradeLegacyTuples("write", [legacy("p1", "o1"), legacy("p2", "o1")]),
    ).toEqual([
      ...projectTuples("p1", "o1"),
      projectWorkspaceTuple("p2", "o1"),
    ]);
  });

  test("deletes only the project link, keeping the shared workspace link", () => {
    expect(upgradeLegacyTuples("delete", [legacy("p1", "o1")])).toEqual([
      projectWorkspaceTuple("p1", "o1"),
    ]);
  });

  test("leaves current-shape tuples as they are", () => {
    const current = projectTuples("p1", "o1");

    expect(upgradeLegacyTuples("write", current)).toEqual(current);
  });
});
