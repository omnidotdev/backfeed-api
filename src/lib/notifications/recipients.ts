/**
 * Status-change notification recipients.
 *
 * The people to notify when a post's status changes are those with a stake in
 * it: the reporters behind its signals and everyone who upvoted it. Recipients
 * who turned off post-update emails (notification_preference.postUpdates =
 * false), the actor who made the change, and anyone who can no longer read the
 * post (they left the workspace that owns a private project) are excluded.
 */

import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { notificationPreferences, signals, users, votes } from "lib/db/schema";
import {
  getPostProjectAudience,
  keepPostAudience,
} from "lib/notifications/audience";

import type { dbPool } from "lib/db/db";
import type { MembershipCheck } from "lib/notifications/audience";

type Db = typeof dbPool;

/** A person to email about a status change. */
interface Recipient {
  id: string;
  email: string;
  /** IDP user id, which keys the recipient's profile URL */
  identityProviderId: string;
}

/**
 * Resolve the distinct, opted-in recipients for a post's status change: its
 * upvoters and signal reporters, minus the actor, anyone who opted out, and
 * anyone who can no longer read the post.
 */
export const getStatusChangeRecipients = async (
  db: Db,
  postId: string,
  actorId: string | null,
  isMember?: MembershipCheck,
): Promise<Recipient[]> => {
  const [upvoters, reporters] = await Promise.all([
    db
      .select({ userId: votes.userId })
      .from(votes)
      .where(and(eq(votes.postId, postId), eq(votes.voteType, "up"))),
    db
      .select({ userId: signals.userId })
      .from(signals)
      .where(and(eq(signals.postId, postId), isNotNull(signals.userId))),
  ]);

  const userIds = new Set<string>();
  for (const { userId } of upvoters) userIds.add(userId);
  for (const { userId } of reporters) if (userId) userIds.add(userId);
  if (actorId) userIds.delete(actorId);

  if (userIds.size === 0) return [];

  // join the (sparse) preference rows; a missing row means defaults-on
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      identityProviderId: users.identityProviderId,
      postUpdates: notificationPreferences.postUpdates,
    })
    .from(users)
    .leftJoin(
      notificationPreferences,
      eq(notificationPreferences.userId, users.id),
    )
    .where(inArray(users.id, [...userIds]));

  const optedIn = rows
    .filter((row) => row.postUpdates !== false && !!row.email)
    .map((row) => ({
      id: row.id,
      email: row.email,
      identityProviderId: row.identityProviderId,
    }));

  // A private post's title and status are only for its current workspace
  return keepPostAudience(
    await getPostProjectAudience(db, postId),
    optedIn,
    isMember,
  );
};
