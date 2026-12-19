import {
  ACCESS_TOKEN_ERROR,
  AuthenticationError,
  createAccessTokenVerifier,
  createAuthQueryClient,
  isJwtFormat,
} from "@omnidotdev/providers/graphql";
import { createRemoteJWKSet, decodeJwt } from "jose";
import {
  AUTH_AUDIENCE,
  AUTH_AUDIENCE_MODE,
  AUTH_BASE_URL,
} from "lib/config/env.config";

import type { UserInfoClaims } from "@omnidotdev/providers";
import type { QueryClient } from "@tanstack/query-core";
import type { JWTVerifyGetKey } from "jose";

/**
 * Gatekeeper access token checks.
 *
 * Gatekeeper signs every product's tokens with the same keys, so a signature
 * and issuer check alone accepts a token minted for any Omni API, including one
 * a person approved for a third-party app on another product. A JWT must
 * therefore name this API in its audience. Opaque tokens carry no audience and
 * are validated by userinfo: Gatekeeper issues them only to first-party
 * clients without a registered resource, such as backfeed-app
 */

/**
 * `log` accepts a JWT whose audience names another API the old way
 * (signature, issuer, userinfo) and logs it, so a rollout can confirm no real
 * caller depends on it; `enforce` refuses it
 */
export type AudienceMode = "log" | "enforce";

/** Backfeed's own resource identifier, the audience its JWTs carry */
const DEFAULT_AUDIENCE = "https://api.backfeed.omni.dev";

/**
 * Parse a comma-separated audience list, falling back when it names none
 * @param value - Raw `AUTH_AUDIENCE`
 */
export const parseAudiences = (value: string | undefined): string[] => {
  const audiences = (value ?? "")
    .split(",")
    .map((audience) => audience.trim())
    .filter((audience) => audience.length > 0);

  return audiences.length > 0 ? audiences : [DEFAULT_AUDIENCE];
};

/**
 * Parse `AUTH_AUDIENCE_MODE`. Anything but `enforce` is `log`
 * @param value - Raw `AUTH_AUDIENCE_MODE`
 */
export const parseAudienceMode = (value: string | undefined): AudienceMode =>
  value?.trim().toLowerCase() === "enforce" ? "enforce" : "log";

interface AccessTokenCheckConfig {
  /** Gatekeeper base URL, also the expected issuer */
  authBaseUrl: string;
  /** Audiences a JWT access token presented to this API may carry */
  audience: readonly string[];
  mode: AudienceMode;
  /** Userinfo cache (defaults to a new one, claims reused for 30 seconds) */
  queryClient?: QueryClient;
  /** Key set override (tests) */
  jwks?: JWTVerifyGetKey;
  /** Fetch override (tests) */
  fetch?: typeof fetch;
  /** Warning sink (defaults to `console.warn`) */
  warn?: (message: string) => void;
}

/**
 * Verify a bearer token and resolve its userinfo claims
 * @throws {AuthenticationError} When the token is refused or cannot be checked
 */
type AccessTokenCheck = (token: string) => Promise<UserInfoClaims>;

/** The audiences and authorized party a JWT names, without verifying it */
const readAudiences = (token: string): { aud: string[]; azp: unknown } => {
  try {
    const { aud, azp } = decodeJwt(token);

    return {
      aud: (Array.isArray(aud) ? aud : [aud]).filter(
        (value): value is string => typeof value === "string",
      ),
      azp,
    };
  } catch {
    throw new AuthenticationError(
      "Access token cannot be decoded",
      ACCESS_TOKEN_ERROR.invalidToken,
    );
  }
};

/**
 * Create the Gatekeeper access token check: signature, issuer, `scope` and an
 * accepted audience for a JWT, userinfo for every token (30 second cache, 5
 * minute outage grace). No JWT that fails is ever retried through userinfo,
 * except a foreign audience while `mode` is `log`
 * @param config - Identity provider, accepted audiences and rollout mode
 */
export const createAccessTokenCheck = (
  config: AccessTokenCheckConfig,
): AccessTokenCheck => {
  const queryClient = config.queryClient ?? createAuthQueryClient();
  const warn = config.warn ?? ((message: string) => console.warn(message));

  // One key set for every verifier, so keys are fetched and cached once
  let remoteJwks: JWTVerifyGetKey | undefined;
  const jwks: JWTVerifyGetKey =
    config.jwks ??
    ((...args) => {
      remoteJwks ??= createRemoteJWKSet(
        new URL(`${config.authBaseUrl.replace(/\/+$/, "")}/jwks`),
      );
      return remoteJwks(...args);
    });

  const verifierFor = (audience: readonly string[]) =>
    createAccessTokenVerifier({
      authBaseUrl: config.authBaseUrl,
      audience,
      queryClient,
      jwks,
      fetch: config.fetch,
    });

  const own = verifierFor(config.audience);

  return async (token) => {
    try {
      return (await own.verify(token)).claims;
    } catch (err) {
      if (
        config.mode !== "log" ||
        !isJwtFormat(token) ||
        !(err instanceof AuthenticationError) ||
        err.code !== ACCESS_TOKEN_ERROR.invalidAudience
      )
        throw err;

      // Signature and issuer already passed: only the audience is foreign.
      // Accept it the old way (signature, issuer, `scope`, then userinfo)
      const { aud, azp } = readAudiences(token);
      warn(
        `[Auth] Accepted an access token for another audience (AUTH_AUDIENCE_MODE=log): aud=${JSON.stringify(aud)} azp=${JSON.stringify(azp ?? null)}`,
      );

      return (await verifierFor(aud).verify(token)).claims;
    }
  };
};

/**
 * Userinfo cache shared by the token check and the organizations plugin, which
 * reads a request's organization claims from it after authentication
 */
export const authQueryClient = createAuthQueryClient();

let accessTokenCheck: AccessTokenCheck | null = null;

/**
 * Verify a bearer token presented to Backfeed: a JWT must name Backfeed in its
 * audience (`AUTH_AUDIENCE`, rollout per `AUTH_AUDIENCE_MODE`), an opaque token
 * is validated by userinfo
 * @throws {AuthenticationError} When the token is refused or cannot be checked
 */
export const verifyBackfeedAccessToken: AccessTokenCheck = async (token) => {
  if (!AUTH_BASE_URL) {
    throw new AuthenticationError(
      "AUTH_BASE_URL is not configured",
      "AUTH_CONFIG_MISSING",
    );
  }

  accessTokenCheck ??= createAccessTokenCheck({
    authBaseUrl: AUTH_BASE_URL,
    audience: parseAudiences(AUTH_AUDIENCE),
    mode: parseAudienceMode(AUTH_AUDIENCE_MODE),
    queryClient: authQueryClient,
  });

  return accessTokenCheck(token);
};
