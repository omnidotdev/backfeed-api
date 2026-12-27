import { describe, expect, test } from "bun:test";

import { projectTuples, projectWorkspaceTuple } from "./projectTuples";
import {
  actualProjectTuples,
  expectedTuplesFromProjects,
  missingTuples,
} from "./reconciler";

describe("expectedTuplesFromProjects", () => {
  test("links each project through its workspace, one workspace link per organization", () => {
    const projects = [
      { id: "p1", organizationId: "o1" },
      { id: "p2", organizationId: "o1" },
      { id: "p3", organizationId: "o2" },
    ];

    expect(expectedTuplesFromProjects(projects)).toEqual([
      ...projectTuples("p1", "o1"),
      projectWorkspaceTuple("p2", "o1"),
      ...projectTuples("p3", "o2"),
    ]);
  });

  test("returns an empty set for no projects", () => {
    expect(expectedTuplesFromProjects([])).toEqual([]);
  });
});

describe("actualProjectTuples", () => {
  const expected = expectedTuplesFromProjects([
    { id: "p1", organizationId: "o1" },
  ]);

  test("keeps the PDP tuples that back Backfeed's projects", () => {
    expect(actualProjectTuples(expected, expected)).toEqual(expected);
  });

  test("ignores tuples another product keeps for its own projects", () => {
    const runaProject = projectTuples("r1", "o9");

    expect(
      actualProjectTuples(expected, [...expected, ...runaProject]),
    ).toEqual(expected);
  });
});

describe("missingTuples", () => {
  test("returns only expected tuples absent from the actual set", () => {
    const expected = expectedTuplesFromProjects([
      { id: "p1", organizationId: "o1" },
      { id: "p2", organizationId: "o1" },
    ]);

    expect(missingTuples(expected, projectTuples("p1", "o1"))).toEqual([
      projectWorkspaceTuple("p2", "o1"),
    ]);
  });

  test("returns nothing when the PDP already has every expected tuple", () => {
    const expected = expectedTuplesFromProjects([
      { id: "p1", organizationId: "o1" },
    ]);

    expect(missingTuples(expected, expected)).toEqual([]);
  });

  test("ignores extra actual tuples not in the expected set", () => {
    const expected = expectedTuplesFromProjects([
      { id: "p1", organizationId: "o1" },
    ]);

    expect(
      missingTuples(expected, [...expected, ...projectTuples("p9", "o9")]),
    ).toEqual([]);
  });
});
