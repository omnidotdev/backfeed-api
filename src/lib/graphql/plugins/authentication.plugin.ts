import { useGenericAuth } from "@envelop/generic-auth";
import { upsertActiveUser } from "@omnidotdev/providers/deleted-identity";
import {
  AuthenticationError,
  createAccessTokenVerifier,
  createAuthQueryClient,
  createGetOrganizationClaimsFromCache,
  extractBearerToken,
  isIntrospectionQuery,
  resolveAccessTokenMode,
} from "@omnidotdev/providers/graphql";
import { eq } from "drizzle-orm";
import {
  AUTH_AUDIENCE,
  AUTH_AUDIENCE_MODE,
  AUTH_BASE_URL,
  AUTH_CLIENT_IDS,
  isDevEnv,
  protectRoutes,
} from "lib/config/env.config";
import { users } from "lib/db/schema";
import { isTokenRefused, sessionUnavailable } from "lib/graphql/sessionErrors";
import describeError from "lib/logging/describeError";

import type { ResolveUserFn } from "@envelop/generic-auth";
import type {
  AccessTokenVerifier,
  AccessTokenVerifierConfig,
} from "@omnidotdev/providers/graphql";
import type { InsertUser, SelectUser } from "lib/db/schema";
import type { GraphQLContext } from "lib/graphql/createGraphqlContext";

/**
 * Userinfo cache shared by the access token verifier and the organizations
 * plugin. Claims are cached per token for 30 seconds, so a token the IDP stops
 * honoring (expired, or revoked at sign-out) stops authenticating within 30
 * seconds; the entry outlives the request that fetched it, so the
 * organizations plugin still reads it later in the same request
 */
const authQueryClient = createAuthQueryClient();

/** Extract organization claims from cached userinfo for a given access token */
export const getOrganizationClaimsFromCache =
  createGetOrganizationClaimsFromCache(authQueryClient);

/** Backfeed's own resource identifier, the audience its JWTs carry */
const DEFAULT_AUDIENCE = "https://api.backfeed.omni.dev";

/**
 * Create Backfeed's Gatekeeper access token verifier from env values. A JWT
 * must name Backfeed in its audience (`AUTH_AUDIENCE`) and an opaque token
 * must come from one of Backfeed's own clients (`AUTH_CLIENT_IDS`); a token
 * refused only by that policy is logged, not refused, until
 * `AUTH_AUDIENCE_MODE=enforce`
 * @param config - Raw env values, plus overrides for tests
 */
export const createBackfeedTokenVerifier = ({
  audience,
  mode,
  ...config
}: Omit<AccessTokenVerifierConfig, "audience" | "mode"> & {
  /** Raw comma-separated `AUTH_AUDIENCE` */
  audience?: string;
  /** Raw `AUTH_AUDIENCE_MODE` */
  mode?: string;
}): AccessTokenVerifier =>
  createAccessTokenVerifier({
    ...config,
    audience: (audience?.trim() || DEFAULT_AUDIENCE)
      .split(",")
      .map((value) => value.trim()),
    mode: resolveAccessTokenMode(mode),
  });

/** Backfeed's verifier, created on first use so scripts load without AUTH_BASE_URL */
let accessTokenVerifier: AccessTokenVerifier | null = null;

/**
 * Verify a bearer token presented to Backfeed and resolve its userinfo claims
 * @throws {AuthenticationError} When the token is refused or cannot be checked
 */
export const verifyBackfeedAccessToken = async (token: string) => {
  if (!AUTH_BASE_URL) {
    throw new AuthenticationError(
      "AUTH_BASE_URL is not configured",
      "AUTH_CONFIG_MISSING",
    );
  }

  accessTokenVerifier ??= createBackfeedTokenVerifier({
    authBaseUrl: AUTH_BASE_URL,
    audience: AUTH_AUDIENCE,
    clientIds: AUTH_CLIENT_IDS,
    mode: AUTH_AUDIENCE_MODE,
    queryClient: authQueryClient,
  });

  return (await accessTokenVerifier.verify(token)).claims;
};

/**
 * Validate user session and resolve user if successful.
 * @see https://the-guild.dev/graphql/envelop/plugins/use-generic-auth#getting-started
 */
export const createResolveUser =
  (
    verify: typeof verifyBackfeedAccessToken,
  ): ResolveUserFn<SelectUser, GraphQLContext> =>
  async (context) => {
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
      const claims = await verify(accessToken);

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

      // An existing user is refreshed with no identity lock: `user.deleted`
      // records the account and deletes its user in one transaction, so a user
      // found here belongs to an account not yet deleted. Every path that
      // creates a user row must go through `upsertActiveUser`, or this lookup
      // would let a deleted account back in
      const [existing] = await context.db
        .update(users)
        .set({ ...rest, updatedAt: new Date().toISOString() })
        .where(eq(users.identityProviderId, identityProviderId))
        .returning();

      if (existing) return existing;

      // A missing user is created under the identity lock shared with
      // `user.deleted`, and refused (null) once the account was deleted, since
      // its token can outlive the deletion
      const user = await upsertActiveUser(
        context.db,
        identityProviderId,
        async (tx) => {
          const [upserted] = await tx
            .insert(users)
            .values(insertedUser)
            .onConflictDoUpdate({
              target: users.identityProviderId,
              set: { ...rest, updatedAt: new Date().toISOString() },
            })
            .returning();

          return upserted;
        },
      );

      if (!user)
        console.warn("[Auth] Sign-in refused: the account was deleted");

      return user;
    } catch (err) {
      if (err instanceof AuthenticationError) {
        console.error(`[Auth] ${err.code}: ${err.message}`);
      } else {
        console.error("[Auth] Unexpected error:", describeError(err));
      }

      // A refused token reads as signed out. Anything else (the identity
      // provider or the database failing) says nothing about the caller, so the
      // request fails and their session is kept
      if (isTokenRefused(err)) return null;

      throw sessionUnavailable();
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
  resolveUserFn: createResolveUser(verifyBackfeedAccessToken),
  mode: "resolve-only",
});

export default authenticationPlugin;
