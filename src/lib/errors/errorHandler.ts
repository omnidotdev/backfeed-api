import {
  Elysia,
  ElysiaCustomStatusResponse,
  InvalidCookieSignature,
  NotFoundError,
  ParseError,
  ValidationError,
} from "elysia";
import describeError from "lib/logging/describeError";

/** Message a caller gets for any unexpected error */
const GENERIC_MESSAGE = "An error occurred";

/**
 * Answers a route throws on purpose: Elysia's own refusals of a request, a
 * thrown `status(...)`, and a thrown response such as a redirect
 */
const INTENDED = [
  ElysiaCustomStatusResponse,
  InvalidCookieSignature,
  NotFoundError,
  ParseError,
  Response,
  ValidationError,
];

/**
 * Error handler for every route of the app that uses it (`global`: a plugin's
 * hooks otherwise cover only its own routes). Mount it before the routes, since
 * a route only gets the hooks registered ahead of it.
 *
 * An intended answer is left to Elysia. Anything else is unexpected and answers
 * a generic 500, whatever status the error or `set.status` carries, so refuse a
 * request by returning or throwing `status(...)`, never a plain `Error`. The
 * log names the route's pattern and the error's name and code, never its
 * message, which can repeat the request's data
 */
const errorHandler = new Elysia({ name: "error-handler" }).onError(
  { as: "global" },
  ({ error, request, route, set }) => {
    if (INTENDED.some((type) => error instanceof type)) return;

    console.error(
      `[Error] ${request.method} ${route}: ${describeError(error)}`,
    );

    // Replaces a status the route set, or one the error carries
    set.status = 500;
    return { error: GENERIC_MESSAGE };
  },
);

export default errorHandler;
