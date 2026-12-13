import { TYPES, listOfCodec } from "postgraphile/@dataplan/pg";
import { context, lambda } from "postgraphile/grafast";
import { sql } from "postgraphile/pg-sql2";

import type { OrganizationClaim } from "lib/auth/organizations";
import type { dbPool } from "lib/db/db";
import type { PgSelectStep } from "postgraphile/@dataplan/pg";
import type { SQL } from "postgraphile/pg-sql2";

/**
 * How a table's rows reach the project that owns them. Each entry names the
 * column holding the parent's id and the parent it points at; a nullable
 * column leaves rows without that parent visible, since they are not under a
 * project
 */
type ProjectPath = Array<{
  column: string;
  parent: "project" | "post" | "comment";
  nullable?: boolean;
}>;

/**
 * Every table whose rows belong to a project, so a private project hides
 * them. The project itself is checked on its own columns
 */
export const PROJECT_SCOPED_TABLES: Record<string, ProjectPath | "project"> = {
  project: "project",
  post: [{ column: "project_id", parent: "project" }],
  tag: [{ column: "project_id", parent: "project" }],
  project_link: [{ column: "project_id", parent: "project" }],
  project_status_config: [{ column: "project_id", parent: "project" }],
  signal_cluster: [{ column: "project_id", parent: "project" }],
  // An untriaged signal has no project yet
  signal: [{ column: "project_id", parent: "project", nullable: true }],
  comment: [{ column: "post_id", parent: "post" }],
  vote: [{ column: "post_id", parent: "post" }],
  post_tag: [{ column: "post_id", parent: "post" }],
  post_status_change: [{ column: "post_id", parent: "post" }],
  attachment: [{ column: "post_id", parent: "post" }],
  post_reference: [{ column: "target_post_id", parent: "post" }],
  // A reaction is on a post or on a comment
  reaction: [
    { column: "post_id", parent: "post", nullable: true },
    { column: "comment_id", parent: "comment", nullable: true },
  ],
};

/** Postgres type of the workspace id list bound into the visibility check */
const organizationIdsCodec = listOfCodec(TYPES.text);

/**
 * Workspaces whose private projects a caller may read: those their token
 * claims, and none without a signed-in user
 */
export const memberOrganizationIds = (
  observer: unknown,
  organizations: OrganizationClaim[] | null | undefined,
): string[] =>
  observer
    ? (organizations ?? [])
        .map((organization) => organization.id)
        .filter((id): id is string => typeof id === "string")
    : [];

/**
 * `memberOrganizationIds` over the request context. Shared (not inline) so the
 * lambda steps of every select in a request deduplicate into one
 */
const contextOrganizationIds = ([observer, organizations]: readonly [
  unknown,
  unknown,
]): string[] =>
  memberOrganizationIds(observer, organizations as OrganizationClaim[] | null);

/**
 * SQL true when the project is public or in one of the workspaces. The id is
 * compared as text so a claim that is not a UUID never fails the query
 */
const projectIsVisible = (project: SQL, organizationIds: SQL): SQL =>
  sql`(${project}.is_public or ${project}.organization_id::text = any(${organizationIds}))`;

/** The next step from a post or comment toward its project */
const NEXT_PARENT = {
  post: { column: "project_id", parent: "project" },
  comment: { column: "post_id", parent: "post" },
} as const;

/** SQL true when the row `id` of `parent` sits under a visible project */
const parentIsVisible = (
  parent: "project" | "post" | "comment",
  id: SQL,
  organizationIds: SQL,
): SQL => {
  const alias = sql.identifier(Symbol(`visible_${parent}`));

  let condition: SQL;
  if (parent === "project") {
    condition = projectIsVisible(alias, organizationIds);
  } else {
    const next = NEXT_PARENT[parent];
    condition = parentIsVisible(
      next.parent,
      sql`${alias}.${sql.identifier(next.column)}`,
      organizationIds,
    );
  }

  return sql`exists (select 1 from public.${sql.identifier(parent)} as ${alias} where ${alias}.id = ${id} and ${condition})`;
};

/**
 * Limit a select on a project-scoped table to rows the caller may read: rows
 * of public projects, and of private projects in the caller's workspaces.
 * Installed as the resource's `selectAuth`, so it applies to every read of
 * the table (lists, connections, single-row lookups, nested relations and
 * their totals)
 */
export const applyProjectVisibility = (
  $select: PgSelectStep,
  table: string,
): void => {
  const path = PROJECT_SCOPED_TABLES[table];
  if (!path) return;

  const $organizationIds = lambda(
    [context().get("observer"), context().get("organizations")],
    contextOrganizationIds,
    true,
  );
  const organizationIds = $select.placeholder(
    $organizationIds,
    organizationIdsCodec,
  );

  if (path === "project") {
    $select.where(projectIsVisible($select.alias, organizationIds));
    return;
  }

  for (const { column, parent, nullable } of path) {
    const id = sql`${$select.alias}.${sql.identifier(column)}`;
    const visible = parentIsVisible(parent, id, organizationIds);
    $select.where(nullable ? sql`(${id} is null or ${visible})` : visible);
  }
};

/**
 * Whether a caller may read a project, for reads outside the generated
 * selects (e.g. duplicate detection's raw query)
 */
export const isProjectVisible = async (
  db: typeof dbPool,
  projectId: string,
  organizationIds: string[],
): Promise<boolean> => {
  const project = await db.query.projects.findFirst({
    where: (table, { eq }) => eq(table.id, projectId),
    columns: { isPublic: true, organizationId: true },
  });

  return (
    !!project &&
    (project.isPublic || organizationIds.includes(project.organizationId))
  );
};
