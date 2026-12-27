import {
  Elysia,
  ElysiaCustomStatusResponse,
  InvalidCookieSignature,
  InvalidFileType,
  NotFoundError,
  ParseError,
  ValidationError,
} from "elysia";
import describeError, { stackFrames } from "lib/logging/describeError";
import { giveBackSlots } from "lib/middleware/refundingRateLimit";

/** Message a caller gets for any unexpected error */
const GENERIC_MESSAGE = "An error occurred";

/**
 * Answers a route throws on purpose: Elysia's own refusals of a request, a
 * thrown `status(...)`, and a thrown response such as a redirect
 */
const INTENDED = [
  ElysiaCustomStatusResponse,
  InvalidCookieSignature,
  InvalidFileType,
  NotFoundError,
  ParseError,
  Response,
  ValidationError,
];

/**
 * Error handler for the routes mounted after it (`global`: a plugin's hooks
 * otherwise cover only its own routes). Mount it first: it answers before a
 * rate limiter's own error hook can run, so it gives a failed request's slot
 * back itself.
 *
 * An intended answer is left to Elysia. Anything else is unexpected and answers
 * a generic 500, whatever status the error or `set.status` carries, so refuse a
 * request by returning or throwing `status(...)`, never a plain `Error`. The
 * log names the route's pattern, what the error is and where it came from,
 * never its message, which can repeat the request's data
 */
const errorHandler = new Elysia({ name: "error-handler" }).onError(
  { as: "global" },
  async ({ error, request, route, set }) => {
    await giveBackSlots(request);

    if (INTENDED.some((type) => error instanceof type)) return;

    console.error(
      [
        `[Error] ${request.method} ${route}: ${describeError(error)}`,
        ...stackFrames(error),
      ].join("\n"),
    );

    // Replaces a status the route set, or one the error carries
    set.status = 500;
    return { error: GENERIC_MESSAGE };
  },
);

export default errorHandler;
