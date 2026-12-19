import { useGenericAuth } from "@envelop/generic-auth";
import {
  AuthenticationError,
  createGetOrganizationClaimsFromCache,
  extractBearerToken,
  isIntrospectionQuery,
} from "@omnidotdev/providers/graphql";
import {
  authQueryClient,
  verifyBackfeedAccessToken,
} from "lib/auth/accessToken";
import { isDevEnv, protectRoutes } from "lib/config/env.config";
import { users } from "lib/db/schema";

import type { ResolveUserFn } from "@envelop/generic-auth";
import type { InsertUser, SelectUser } from "lib/db/schema";
import type { GraphQLContext } from "lib/graphql/createGraphqlContext";

/**
 * Extract organization claims from cached userinfo for a given access token.
 * Userinfo claims are cached per token for 30 seconds, so a token the IDP
 * stops honoring (expired, or revoked at sign-out) stops authenticating within
 * 30 seconds; the entry outlives the request that fetched it, so the
 * organizations plugin still reads it later in the same request
 */
export const getOrganizationClaimsFromCache =
  createGetOrganizationClaimsFromCache(authQueryClient);

/**
 * Validate user session and resolve user if successful.
 * @see https://the-guild.dev/graphql/envelop/plugins/use-generic-auth#getting-started
 */
const resolveUser: ResolveUserFn<SelectUser, GraphQLContext> = async (
  context,
) => {
  try {
    const accessToken = extractBearerToken(
      context.request.headers.get("authorization"),
    );

    if (!accessToken) {
      if (!protectRoutes) return null;

      // Allow unauthenticated introspection queries in development (e.g., for graphql-codegen)
      if (isDevEnv) {
        const params = (context as { params?: { query?: string } }).params;
        if (isIntrospectionQuery(params?.query)) return null;
      }

      throw new AuthenticationError(
        "Invalid or missing access token",
        "MISSING_TOKEN",
      );
    }

    // A JWT must be a Backfeed access token (signature, issuer, audience,
    // `scope`); every token is then checked by userinfo, cached for 30 seconds
    const claims = await verifyBackfeedAccessToken(accessToken);

    if (!claims.email)
      throw new AuthenticationError(
        "Missing required 'email' claim",
        "MISSING_EMAIL_CLAIM",
      );

    const insertedUser: InsertUser = {
      identityProviderId: claims.sub,
      name: claims.name ?? claims.preferred_username ?? claims.email,
      username: claims.preferred_username,
      avatarUrl: claims.picture,
      email: claims.email,
    };

    const { identityProviderId, ...rest } = insertedUser;

    const [user] = await context.db
      .insert(users)
      .values(insertedUser)
      .onConflictDoUpdate({
        target: users.identityProviderId,
        set: {
          ...rest,
          updatedAt: new Date().toISOString(),
        },
      })
      .returning();

    return user;
  } catch (err) {
    if (err instanceof AuthenticationError) {
      console.error(`[Auth] ${err.code}: ${err.message}`);
    } else {
      console.error("[Auth] Unexpected error:", err);
    }

    return null;
  }
};

/**
 * Authentication plugin.
 *
 * Uses "resolve-only" mode to allow unauthenticated queries (public board access).
 * Mutations are protected by authorization plugins that check for observer.
 *
 * @see https://the-guild.dev/graphql/envelop/plugins/use-generic-auth
 */
const authenticationPlugin = useGenericAuth({
  contextFieldName: "observer",
  resolveUserFn: resolveUser,
  mode: "resolve-only",
});

export default authenticationPlugin;
