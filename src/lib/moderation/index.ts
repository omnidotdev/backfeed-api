/**
 * Content moderation via Say Less.
 *
 * Thin, swappable provider (mirrors the embedding provider): with no
 * `SAY_LESS_URL`, moderation is a noop that allows everything; when configured,
 * content is checked against the Say Less `/check` endpoint and flagged content
 * is rejected. Failures fail OPEN (allow) so an outage never blocks legitimate
 * input.
 */

import {
  CONTENT_REFUSED,
  contentCheckGraphQLCode,
  contentCheckMessage,
} from "@omnidotdev/providers/content-check";
import { GraphQLError } from "graphql";
import { SAY_LESS_API_KEY, SAY_LESS_URL } from "lib/config/env.config";

/**
 * Shown to the user when moderation refuses their text: the fleet content
 * check message, which names no service, category or score
 */
const CONTENT_REFUSED_MESSAGE = contentCheckMessage(CONTENT_REFUSED, {
  kind: "text",
});

/** Longest a check may hold up the text it checks, in milliseconds */
const CHECK_TIMEOUT_MS = 3000;

interface ModerationResult {
  flagged: boolean;
}

/** Parse the Say Less `/check` response (`{ result: { flagged } }`). */
const parseModerationResponse = (payload: unknown): ModerationResult => ({
  flagged: Boolean(
    (payload as { result?: { flagged?: unknown } } | null)?.result?.flagged,
  ),
});

/**
 * Check text against the moderation provider. Returns `{ flagged: false }` when
 * moderation is disabled or the provider errors (fail open).
 */
export const moderateText = async (text: string): Promise<ModerationResult> => {
  if (!SAY_LESS_URL || !text.trim()) return { flagged: false };

  try {
    const response = await fetch(`${SAY_LESS_URL}/check`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(SAY_LESS_API_KEY ? { "x-api-key": SAY_LESS_API_KEY } : {}),
      },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(
        `[Moderation] Say Less returned ${response.status}; allowing`,
      );
      return { flagged: false };
    }
    return parseModerationResponse(await response.json());
  } catch (error) {
    console.error("[Moderation] Check failed; allowing:", error);
    return { flagged: false };
  }
};

/**
 * Map a moderation result to the error that rejects the write, or `null` to
 * allow it. A `GraphQLError` with `CONTENT_REFUSED` passes Yoga's error
 * masking, so the app can tell the user their text was refused without naming
 * why
 */
export const moderationRefusal = (
  result: ModerationResult,
): GraphQLError | null =>
  result.flagged
    ? new GraphQLError(CONTENT_REFUSED_MESSAGE, {
        extensions: { code: contentCheckGraphQLCode(CONTENT_REFUSED) },
      })
    : null;
