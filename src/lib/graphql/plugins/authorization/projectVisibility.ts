import { TYPES, listOfCodec } from "postgraphile/@dataplan/pg";
import { context, lambda } from "postgraphile/grafast";
import { sql } from "postgraphile/pg-sql2";

import type { OrganizationClaim } from "lib/auth/organizations";
import type { dbPool } from "lib/db/db";
import type { PgSelectStep } from "postgraphile/@dataplan/pg";
import type { SQL } from "postgraphile/pg-sql2";

/** A project's visibility and the workspace that owns it */
type ProjectAccess = { isPublic: boolean; organizationId: string };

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
 * SQL true when the workspace id is one of the caller's. Compared as text so
 * a claim that is not a UUID never fails the query
 */
const isMemberOf = (organizationId: SQL, organizationIds: SQL): SQL =>
  sql`${organizationId}::text = any(${organizationIds})`;

/** SQL true when the project is public or in one of the caller's workspaces */
const projectIsVisible = (project: SQL, organizationIds: SQL): SQL =>
  sql`(${project}.is_public or ${isMemberOf(sql`${project}.organization_id`, organizationIds)})`;

/** The next step from a post or comment toward its project */
const NEXT_PARENT = {
  post: { column: "project_id", parent: "project" },
  comment: { column: "post_id", parent: "post" },
} as const;

/**
 * SQL true when the row `id` of `parent` sits under a project the caller may
 * read. With `membersOnly`, the project must be in one of the caller's
 * workspaces even when it is public
 */
const parentIsVisible = (
  parent: "project" | "post" | "comment",
  id: SQL,
  organizationIds: SQL,
  membersOnly = false,
): SQL => {
  const alias = sql.identifier(Symbol(`visible_${parent}`));

  let condition: SQL;
  if (parent === "project") {
    condition = membersOnly
      ? isMemberOf(sql`${alias}.organization_id`, organizationIds)
      : projectIsVisible(alias, organizationIds);
  } else {
    const next = NEXT_PARENT[parent];
    condition = parentIsVisible(
      next.parent,
      sql`${alias}.${sql.identifier(next.column)}`,
      organizationIds,
      membersOnly,
    );
  }

  return sql`exists (select 1 from public.${sql.identifier(parent)} as ${alias} where ${alias}.id = ${id} and ${condition})`;
};

/** Visibility of a table whose rows hang off a parent row's column */
const underParent =
  (
    column: string,
    parent: "project" | "post" | "comment",
    { nullable = false, membersOnly = false } = {},
  ) =>
  (row: SQL, organizationIds: SQL): SQL => {
    const id = sql`${row}.${sql.identifier(column)}`;
    const visible = parentIsVisible(parent, id, organizationIds, membersOnly);
    // A null parent column means the row is not under that parent at all
    return nullable ? sql`(${id} is null or ${visible})` : visible;
  };

/**
 * The read check of every table whose rows belong to a project or a
 * workspace. Board content follows its project: public projects are readable
 * by anyone, private ones by their workspace. Signals (raw feedback, such as
 * an inbound email's body and sender) and the clusters built from them are
 * the workspace's own on every project
 */
export const VISIBILITY_CHECKS: Record<
  string,
  (row: SQL, organizationIds: SQL) => SQL
> = {
  project: projectIsVisible,
  post: underParent("project_id", "project"),
  tag: underParent("project_id", "project"),
  project_link: underParent("project_id", "project"),
  project_status_config: underParent("project_id", "project"),
  comment: underParent("post_id", "post"),
  vote: underParent("post_id", "post"),
  post_tag: underParent("post_id", "post"),
  post_status_change: underParent("post_id", "post"),
  attachment: underParent("post_id", "post"),
  post_reference: underParent("target_post_id", "post"),
  // A reaction is on a post or on a comment
  reaction: (row, organizationIds) =>
    sql`(${underParent("post_id", "post", { nullable: true })(row, organizationIds)} and ${underParent("comment_id", "comment", { nullable: true })(row, organizationIds)})`,
  signal: (row, organizationIds) =>
    isMemberOf(sql`${row}.organization_id`, organizationIds),
  signal_cluster: underParent("project_id", "project", { membersOnly: true }),
};

/**
 * Limit a select on a project or workspace table to rows the caller may read
 * (see `VISIBILITY_CHECKS`). Installed as the resource's `selectAuth`, so it
 * applies to every read of the table (lists, connections, single-row lookups,
 * nested relations and their totals)
 */
export const applyProjectVisibility = (
  $select: PgSelectStep,
  table: string,
): void => {
  const check = VISIBILITY_CHECKS[table];
  if (!check) return;

  const $organizationIds = lambda(
    [context().get("observer"), context().get("organizations")],
    contextOrganizationIds,
    true,
  );
  const organizationIds = $select.placeholder(
    $organizationIds,
    organizationIdsCodec,
  );

  $select.where(check($select.alias, organizationIds));
};

/**
 * A value only the workspace may see (e.g. a project's inbound email key):
 * the value for a signed-in member of the workspace, otherwise null
 */
export const valueForWorkspace = <T>(
  organizationId: unknown,
  value: T,
  observer: unknown,
  organizations: OrganizationClaim[] | null | undefined,
): T | null =>
  typeof organizationId === "string" &&
  memberOrganizationIds(observer, organizations).includes(organizationId)
    ? value
    : null;

/** Whether a project is public or in one of the caller's workspaces */
export const isVisibleTo = (
  project: ProjectAccess,
  organizationIds: string[],
): boolean =>
  project.isPublic || organizationIds.includes(project.organizationId);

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

  return !!project && isVisibleTo(project, organizationIds);
};

/**
 * Whether a caller may read, and so write under, a post: its project is
 * public or in one of the caller's workspaces. False for a missing post
 */
export const isPostVisible = async (
  db: typeof dbPool,
  postId: string,
  organizationIds: string[],
): Promise<boolean> => {
  const post = await db.query.posts.findFirst({
    where: (table, { eq }) => eq(table.id, postId),
    columns: { id: true },
    with: { project: { columns: { isPublic: true, organizationId: true } } },
  });

  return !!post && isVisibleTo(post.project, organizationIds);
};

/** `isPostVisible` for the post a comment is on. False for a missing comment */
export const isCommentVisible = async (
  db: typeof dbPool,
  commentId: string,
  organizationIds: string[],
): Promise<boolean> => {
  const comment = await db.query.comments.findFirst({
    where: (table, { eq }) => eq(table.id, commentId),
    columns: { postId: true },
  });

  return !!comment && isPostVisible(db, comment.postId, organizationIds);
};
