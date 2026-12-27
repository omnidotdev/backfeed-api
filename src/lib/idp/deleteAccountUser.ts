import { recordDeletedIdentity } from "@omnidotdev/providers/deleted-identity";
import { eq } from "drizzle-orm";
import { users } from "lib/db/schema";

import type { dbPool } from "lib/db/db";

/** Gatekeeper user ids, as the user table stores them (a uuid column) */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Record a Gatekeeper account as deleted and delete its local user, in one
 * transaction. Foreign keys take the posts, comments, votes, reactions,
 * attachments, notifications and preferences of the user with it.
 *
 * The record comes first: it takes the account's identity lock before any row
 * lock, so a sign-in creating the user (`upsertActiveUser`) either commits
 * before the user is deleted here, and is deleted, or waits and is refused. No
 * transaction takes that lock while holding rows, so it adds no deadlock. An
 * account Backfeed never saw is recorded too. Idempotent, since the identity
 * provider sends `user.deleted` twice
 * @param db - Database to delete from
 * @param identityProviderId - The deleted account's Gatekeeper id
 * @returns The deleted local user's id, or null when there was none
 */
export const deleteAccountUser = (
  db: typeof dbPool,
  identityProviderId: string,
): Promise<string | null> =>
  db.transaction(
    async (tx) => {
      await recordDeletedIdentity(tx, identityProviderId);

      // Accounts are stored by uuid, so any other id has no user (and would
      // fail the uuid comparison, undoing the record)
      if (!UUID.test(identityProviderId)) return null;

      const [deleted] = await tx
        .delete(users)
        .where(eq(users.identityProviderId, identityProviderId))
        .returning({ id: users.id });

      return deleted?.id ?? null;
    },
    // The identity lock needs it, whatever the database default
    { isolationLevel: "read committed" },
  );
