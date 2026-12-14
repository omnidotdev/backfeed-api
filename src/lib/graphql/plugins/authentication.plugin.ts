import { useGenericAuth } from "@envelop/generic-auth";
import { verifyAccessToken as verifyJwt } from "@omnidotdev/providers";
import {
  AuthenticationError,
  createAuthQueryClient,
  createGetOrganizationClaimsFromCache,
  extractBearerToken,
  isIntrospectionQuery,
  validateClaims,
} from "@omnidotdev/providers/graphql";
import { fetchWithOutageGrace } from "lib/auth/userInfoOutage";
import { AUTH_BASE_URL, isDevEnv, protectRoutes } from "lib/config/env.config";
import { users } from "lib/db/schema";
import { logSafeError } from "lib/logging/logSafeError";

import type { ResolveUserFn } from "@envelop/generic-auth";
import type { UserInfoClaims } from "@omnidotdev/providers";
import type { InsertUser, SelectUser } from "lib/db/schema";
import type { GraphQLContext } from "lib/graphql/createGraphqlContext";

/**
 * Userinfo claims are cached per token for 30 seconds and dropped a minute
 * after their last fetch (set per query below), so a token the IDP stops
 * honoring (expired, or revoked at sign-out) stops authenticating within 30
 * seconds. The entry outlives the request that fetched it, so the
 * organizations plugin still reads it later in the same request
 */
const queryClient = createAuthQueryClient();

/** Extract organization claims from cached userinfo for a given access token */
export const getOrganizationClaimsFromCache =
  createGetOrganizationClaimsFromCache(queryClient);

/**
 * Verify JWT signature using Gatekeeper's JWKS endpoint.
 * Delegates to shared @omnidotdev/providers verification.
 */
async function verifyAccessToken(token: string): Promise<UserInfoClaims> {
  if (!AUTH_BASE_URL) {
    throw new AuthenticationError(
      "AUTH_BASE_URL is not configured",
      "AUTH_CONFIG_MISSING",
    );
  }

  return verifyJwt(token, { authBaseUrl: AUTH_BASE_URL });
}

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

    // Better Auth OIDC access tokens are opaque tokens, not JWTs.
    // Validation is done via the userinfo endpoint which verifies the token server-side.
    // If the access token looks like a JWT (3 dot-separated parts), we can optionally
    // verify it for additional security, but this is not required.
    const isJwtFormat = accessToken.split(".").length === 3;
    if (isJwtFormat) {
      try {
        const verifiedPayload = await verifyAccessToken(accessToken);
        validateClaims(verifiedPayload, { expectedIssuer: AUTH_BASE_URL });
      } catch (jwtError) {
        // JWT verification failed - this is expected for opaque tokens
        // Continue with userinfo validation which will definitively validate the token
        console.warn(
          "[Auth] JWT verification skipped (opaque token):",
          jwtError instanceof Error ? jwtError.message : jwtError,
        );
      }
    }

    // Fetch user claims from userinfo endpoint - this validates the access token
    // and provides the authoritative user identity claims. fetchQuery honors
    // staleTime; ensureQueryData would serve the cached claims for the life of
    // the process (queries are never garbage collected on a server by default),
    // so an expired or revoked token would keep authenticating
    const claims = await fetchWithOutageGrace(queryClient, {
      queryKey: ["UserInfo", { accessToken }],
      staleTime: 30_000,
      gcTime: 60_000,
      queryFn: async () => {
        const response = await fetch(`${AUTH_BASE_URL}/oauth2/userinfo`, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          signal: AbortSignal.timeout(10_000),
        });

        if (!response.ok) {
          throw new AuthenticationError(
            `Userinfo request failed (${response.status})`,
            "USERINFO_FAILED",
          );
        }

        const userInfoClaims: UserInfoClaims = await response.json();

        return userInfoClaims;
      },
    });

    if (!claims) {
      if (!protectRoutes) return null;

      throw new AuthenticationError(
        "Invalid access token or request failed",
        "INVALID_CLAIMS",
      );
    }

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
      console.error("[Auth] Unexpected error:", logSafeError(err));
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
