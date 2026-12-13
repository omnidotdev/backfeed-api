import { EXPORTABLE } from "graphile-export/helpers";
import { context, lambda } from "postgraphile/grafast";

import type { PgSelectSingleStep } from "postgraphile/@dataplan/pg";

/**
 * A user's email as one caller may see it: their own only. Board authors and
 * voters are public, their addresses are not
 */
export const visibleEmail = (
  userId: unknown,
  email: unknown,
  observer: { id?: unknown } | null | undefined,
): string | null =>
  observer?.id !== undefined &&
  observer.id === userId &&
  typeof email === "string"
    ? email
    : null;

const ownEmailPlan = EXPORTABLE(
  (context, lambda, visibleEmail) => ($user: PgSelectSingleStep) =>
    lambda(
      [$user.get("id"), $user.get("email"), context().get("observer")],
      ([userId, email, observer]) =>
        visibleEmail(userId, email, observer as { id?: unknown } | null),
      true,
    ),
  [context, lambda, visibleEmail],
);

/**
 * Hide every user's email from everyone but that user. The generated `User`
 * type exposed `email` to any caller, token or not, so the public `users`
 * connection listed every account's address. The field stays (a person reads
 * their own) but is nullable and null for anyone else; lookups, filters and
 * ordering by email are removed in SmartTag.plugin
 */
const UserEmailPlugin: GraphileConfig.Plugin = {
  name: "UserEmailPlugin",
  version: "0.0.0",
  schema: {
    hooks: {
      GraphQLObjectType_fields_field(field, build, hookContext) {
        if (
          hookContext.Self.name !== "User" ||
          hookContext.scope.fieldName !== "email"
        ) {
          return field;
        }

        return {
          ...field,
          type: build.graphql.getNullableType(field.type),
          plan: ownEmailPlan,
        };
      },
    },
  },
};

export default UserEmailPlugin;
