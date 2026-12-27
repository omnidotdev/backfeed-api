/**
 * Project tuple shape for Warden.
 *
 * Warden's model links a project to a workspace and a workspace to its
 * organization, the same chain Runa writes. Backfeed has no workspace table,
 * so the workspace id is the organization id:
 * - organization:{orgId} organization workspace:{orgId}
 * - workspace:{orgId} workspace project:{projectId}
 *
 * The model has no `organization` relation on `project`, so the
 * `organization:{orgId}#organization@project:{projectId}` tuple Backfeed used
 * to write is refused. Queued records may still carry it, so the retry path
 * upgrades them with {@link upgradeLegacyTuples}
 */

import type { TupleKey } from "./types";

/**
 * The workspace->project link for one project
 * @param projectId - Backfeed project id
 * @param organizationId - The project's workspace (organization) id
 */
export const projectWorkspaceTuple = (
  projectId: string,
  organizationId: string,
): TupleKey => ({
  user: `workspace:${organizationId}`,
  relation: "workspace",
  object: `project:${projectId}`,
});

/**
 * The organization->workspace link for one workspace
 * @param organizationId - Workspace (organization) id
 */
const workspaceOrganizationTuple = (organizationId: string): TupleKey => ({
  user: `organization:${organizationId}`,
  relation: "organization",
  object: `workspace:${organizationId}`,
});

/**
 * Every tuple a project needs for its workspace's members to reach it
 * @param projectId - Backfeed project id
 * @param organizationId - The project's workspace (organization) id
 */
export const projectTuples = (
  projectId: string,
  organizationId: string,
): TupleKey[] => [
  workspaceOrganizationTuple(organizationId),
  projectWorkspaceTuple(projectId, organizationId),
];

const tupleKey = (t: TupleKey) => `${t.user}|${t.relation}|${t.object}`;

/** Tuples with duplicates removed, keeping first-seen order */
export const uniqueTuples = (tuples: TupleKey[]): TupleKey[] => {
  const seen = new Set<string>();

  return tuples.filter((t) => {
    const key = tupleKey(t);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const ORGANIZATION_PREFIX = "organization:";
const PROJECT_PREFIX = "project:";

/**
 * Rewrite legacy `organization#organization@project` tuples to the workspace
 * chain. A delete removes only the project link: the organization->workspace
 * link is shared by every project in the workspace (and by Runa)
 * @param operation - The queued operation
 * @param tuples - The queued payload
 */
export const upgradeLegacyTuples = (
  operation: "write" | "delete",
  tuples: TupleKey[],
): TupleKey[] =>
  uniqueTuples(
    tuples.flatMap((t) => {
      const isLegacy =
        t.relation === "organization" &&
        t.user.startsWith(ORGANIZATION_PREFIX) &&
        t.object.startsWith(PROJECT_PREFIX);

      if (!isLegacy) return [t];

      const organizationId = t.user.slice(ORGANIZATION_PREFIX.length);
      const projectId = t.object.slice(PROJECT_PREFIX.length);

      return operation === "write"
        ? projectTuples(projectId, organizationId)
        : [projectWorkspaceTuple(projectId, organizationId)];
    }),
  );
