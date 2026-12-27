import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Deleted identity table: one row per deleted Gatekeeper account, keyed by
 * the SHA-256 of its lowercased id, never the id itself. `user.deleted`
 * records it and sign-in refuses it, so a token still valid after the
 * deletion cannot create the user again (see
 * `@omnidotdev/providers/deleted-identity`, whose contract this matches; the
 * contract test asserts it). Hidden from the generated GraphQL schema
 */
export const deletedIdentityTable = pgTable("deleted_identity", {
  identityHash: text("identity_hash").primaryKey(),
  deletedAt: timestamp("deleted_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
