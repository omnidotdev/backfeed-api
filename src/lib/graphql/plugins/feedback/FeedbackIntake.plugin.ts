/**
 * Feedback Intake Plugin
 *
 * - `rotateIntakeKey` / `removeIntakeKey`: turn a project's feedback intake on
 *   (or replace its key) and off
 * - `dismissSignal` / `restoreSignal`: take pending feedback out of the inbox,
 *   and put it back
 *
 * All four require admin on the workspace that owns the project or signal, like
 * `promoteSignalToPost`. The database work is in `lib/feedback/intake`.
 */

import { eq } from "drizzle-orm";
import { EXPORTABLE } from "graphile-export";
import { GraphQLError } from "graphql";
import { checkPermission } from "lib/authz";
import { projects, signals } from "lib/db/schema";
import {
  dismissSignal,
  removeIntakeKey,
  restoreSignal,
  rotateIntakeKey,
} from "lib/feedback/intake";
import { context, lambda } from "postgraphile/grafast";
import { gql, makeExtendSchemaPlugin } from "postgraphile/utils";

/**
 * A mutation on one project or signal, run only for an admin of the workspace
 * that owns the row
 */
const adminPlan = (
  // biome-ignore lint/suspicious/noExplicitAny: either table, both org-scoped
  table: any,
  argument: "projectId" | "signalId",
  // biome-ignore lint/suspicious/noExplicitAny: each action returns its own value
  action: (db: any, id: string) => Promise<any>,
  fallback: true | null,
) =>
  EXPORTABLE(
    (
      GraphQLError,
      action,
      argument,
      checkPermission,
      context,
      eq,
      fallback,
      lambda,
      table,
    ) =>
      // biome-ignore lint/suspicious/noExplicitAny: Grafast plan signature
      function plan(_$root: any, fieldArgs: any) {
        const $id = fieldArgs.getRaw(argument);
        const $observer = context().get("observer");
        const $db = context().get("db");

        return lambda(
          [$id, $observer, $db],
          // biome-ignore lint/suspicious/noExplicitAny: Grafast lambda values
          async (values: any) => {
            const [id, observer, db] = values;

            if (!observer) throw new GraphQLError("Unauthorized");

            const [row] = await db
              .select({ organizationId: table.organizationId })
              .from(table)
              .where(eq(table.id, id));
            if (!row) throw new GraphQLError("Not found");

            const allowed = await checkPermission(
              observer.identityProviderId,
              "organization",
              row.organizationId,
              "admin",
            );
            if (!allowed) throw new GraphQLError("Insufficient permissions");

            const result = await action(db, id);
            return result ?? fallback;
          },
          false,
        );
      },
    [
      GraphQLError,
      action,
      argument,
      checkPermission,
      context,
      eq,
      fallback,
      lambda,
      table,
    ],
  );

const FeedbackIntakePlugin = makeExtendSchemaPlugin(() => ({
  typeDefs: gql`
    extend type Mutation {
      """
      Turn on feedback intake for a project, or replace its key. Returns the new
      key; the old one stops working.
      """
      rotateIntakeKey(projectId: UUID!): String!
      """
      Turn off feedback intake for a project.
      """
      removeIntakeKey(projectId: UUID!): Boolean!
      """
      Take pending feedback out of the inbox. False when it is no longer pending.
      """
      dismissSignal(signalId: UUID!): Boolean!
      """
      Put dismissed feedback back in the inbox. False when it is not dismissed.
      """
      restoreSignal(signalId: UUID!): Boolean!
    }
  `,
  plans: {
    Mutation: {
      rotateIntakeKey: adminPlan(projects, "projectId", rotateIntakeKey, null),
      removeIntakeKey: adminPlan(projects, "projectId", removeIntakeKey, true),
      dismissSignal: adminPlan(signals, "signalId", dismissSignal, null),
      restoreSignal: adminPlan(signals, "signalId", restoreSignal, null),
    },
  },
}));

export default FeedbackIntakePlugin;
