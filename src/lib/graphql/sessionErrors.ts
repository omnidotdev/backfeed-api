import {
  ACCESS_TOKEN_ERROR,
  AuthenticationError,
} from "@omnidotdev/providers/graphql";
import { GraphQLError } from "graphql";

/**
 * Error codes that read as signed out: the token is missing or was refused, or
 * its claims cannot identify an account
 */
const REFUSAL_CODES = new Set<string>([
  ACCESS_TOKEN_ERROR.invalidToken,
  ACCESS_TOKEN_ERROR.invalidAudience,
  ACCESS_TOKEN_ERROR.notAccessToken,
  ACCESS_TOKEN_ERROR.userinfoRejected,
  ACCESS_TOKEN_ERROR.subjectMismatch,
  ACCESS_TOKEN_ERROR.invalidClient,
  "MISSING_TOKEN",
  "MISSING_EMAIL_CLAIM",
]);

/**
 * Whether resolving the caller failed because their token was refused, as
 * opposed to the identity provider or the database failing. Any other error,
 * including a code this list does not know, is not a refusal
 * @param err - What resolving the caller threw
 */
export const isTokenRefused = (err: unknown): boolean =>
  err instanceof AuthenticationError && REFUSAL_CODES.has(err.code);

/** What a caller is told when their session could not be checked */
export const SESSION_UNAVAILABLE_MESSAGE =
  "We couldn't confirm your session. Try again in a moment.";

/**
 * The request carries a token that could not be checked. Not
 * `UNAUTHENTICATED`, which an app may answer by ending a session that is
 * still valid
 */
export const sessionUnavailable = (): GraphQLError =>
  new GraphQLError(SESSION_UNAVAILABLE_MESSAGE, {
    extensions: { code: "SERVICE_UNAVAILABLE", http: { status: 503 } },
  });
