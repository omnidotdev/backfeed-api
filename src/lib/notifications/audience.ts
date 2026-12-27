/**
 * Notification audience: who may still read a post.
 *
 * Every notification about a post carries its title, and status changes carry
 * its new status, so they only go to people who can still read the post. A
 * public project's posts are readable by anyone. A private project's are
 * readable only by current members of its workspace, so someone who upvoted,
 * reported, commented or was mentioned while a member stops hearing about the
 * post once they leave.
 *
 * Membership is checked live in Warden (`organization:<id>#member`), whose
 * answers the provider caches for 2 minutes. When Warden is unconfigured or
 * unreachable, a private post notifies no one rather than risk telling a
 * former member.
 */

import { inArray } from "drizzle-orm";
import { users } from "lib/db/schema";
import { authz } from "lib/providers";

import type { AuthzProvider } from "@omnidotdev/providers";
import type { dbPool } from "lib/db/db";

type Db = typeof dbPool;

/** Who can read a project's posts */
interface ProjectAudience {
  isPublic: boolean;
  organizationId: string;
}

/**
 * Resolve which of the given IDP user ids are current members of the
 * workspace. Throws when membership cannot be checked
 */
export type MembershipCheck = (
  organizationId: string,
  identityProviderIds: string[],
) => Promise<Set<string>>;

/** Most checks sent to Warden in one batch request */
const MEMBERSHIP_BATCH_SIZE = 50;

/**
 * Check workspace membership in Warden. Only a real `true` counts as a member;
 * an unconfigured provider or a failed check throws so callers fail closed
 */
export const checkWorkspaceMembers = async (
  organizationId: string,
  identityProviderIds: string[],
  provider: Pick<
    AuthzProvider,
    "checkPermission" | "checkPermissionsBatch"
  > | null = authz ?? null,
): Promise<Set<string>> => {
  if (!provider) throw new Error("authorization is not configured");

  const members = new Set<string>();
  const ids = [...new Set(identityProviderIds)];

  for (let start = 0; start < ids.length; start += MEMBERSHIP_BATCH_SIZE) {
    const chunk = ids.slice(start, start + MEMBERSHIP_BATCH_SIZE);
    const checks = chunk.map((userId) => ({
      userId,
      resourceType: "organization" as const,
      resourceId: organizationId,
      permission: "member" as const,
    }));

    const results = provider.checkPermissionsBatch
      ? await provider.checkPermissionsBatch(checks)
      : await Promise.all(
          checks.map(async (check) => ({
            ...check,
            allowed: await provider.checkPermission(
              check.userId,
              check.resourceType,
              check.resourceId,
              check.permission,
            ),
          })),
        );

    for (const result of results)
      if (result.allowed === true) members.add(result.userId);
  }

  return members;
};

/**
 * Keep the people who may still read a post in the given project: everyone for
 * a public project, current workspace members for a private one. A missing
 * project (the post is gone) or a failed membership check keeps no one
 */
export const keepPostAudience = async <
  T extends { identityProviderId: string },
>(
  project: ProjectAudience | null | undefined,
  people: T[],
  isMember: MembershipCheck = checkWorkspaceMembers,
): Promise<T[]> => {
  if (!project || people.length === 0) return [];
  if (project.isPublic) return people;

  let members: Set<string>;
  try {
    members = await isMember(
      project.organizationId,
      people.map((person) => person.identityProviderId),
    );
  } catch (error) {
    console.error(
      "[Notifications] Workspace membership check failed, skipping private post notifications:",
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }

  return people.filter((person) => members.has(person.identityProviderId));
};

/** The audience of the project a post is in, or null for a missing post */
export const getPostProjectAudience = async (
  db: Db,
  postId: string,
): Promise<ProjectAudience | null> => {
  const post = await db.query.posts.findFirst({
    where: (table, { eq }) => eq(table.id, postId),
    columns: { id: true },
    with: { project: { columns: { isPublic: true, organizationId: true } } },
  });

  return post?.project ?? null;
};

/**
 * Narrow user ids (Backfeed's own) to those who may still read the post.
 * Order is kept
 */
export const filterPostAudience = async (
  db: Db,
  postId: string,
  userIds: string[],
  isMember?: MembershipCheck,
): Promise<string[]> => {
  if (userIds.length === 0) return [];

  const project = await getPostProjectAudience(db, postId);
  if (!project) return [];
  if (project.isPublic) return userIds;

  const people = await db
    .select({ id: users.id, identityProviderId: users.identityProviderId })
    .from(users)
    .where(inArray(users.id, userIds));

  const kept = new Set(
    (await keepPostAudience(project, people, isMember)).map(({ id }) => id),
  );

  return userIds.filter((id) => kept.has(id));
};
