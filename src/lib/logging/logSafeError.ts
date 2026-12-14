import { DrizzleQueryError } from "drizzle-orm";
import { GraphQLError } from "graphql";

import type { YogaLogger } from "graphql-yoga";

/**
 * The error a GraphQL error was located from, which its message repeats, so a
 * failed query inside a resolver is recognized through its GraphQL wrapper
 */
const unwrapGraphQLError = (error: unknown): unknown => {
  let current = error;

  while (current instanceof GraphQLError && current.originalError) {
    current = current.originalError;
  }

  return current;
};

/**
 * What a failure may log: its name and message, except a failed query's,
 * whose message carries the query's parameters (a user's email and name, a
 * post's title and description, an inbound feedback email), so its underlying
 * driver error is named instead
 */
export const logSafeError = (error: unknown): string => {
  const unwrapped = unwrapGraphQLError(error);

  if (!(unwrapped instanceof Error)) return "unknown error";

  if (unwrapped instanceof DrizzleQueryError) {
    return unwrapped.cause instanceof Error
      ? `failed query: ${unwrapped.cause.message}`
      : "failed query";
  }

  return `${unwrapped.name}: ${unwrapped.message}`;
};

/**
 * A failure's stack trace for triage, or the stack of a failed query's
 * underlying driver error, never the query error's own (its first line is the
 * message carrying the parameters)
 */
export const logSafeStack = (error: unknown): string | undefined => {
  const unwrapped = unwrapGraphQLError(error);

  if (unwrapped instanceof DrizzleQueryError) {
    return unwrapped.cause instanceof Error ? unwrapped.cause.stack : undefined;
  }

  return unwrapped instanceof Error ? unwrapped.stack : undefined;
};

/** A value Yoga logs, with any error reduced to its safe message and stack */
const toSafeLogArgs = (arg: unknown): unknown[] => {
  if (!(arg instanceof Error)) return [arg];

  const stack = logSafeStack(arg);

  return stack ? [logSafeError(arg), stack] : [logSafeError(arg)];
};

/**
 * Yoga's logger. Yoga logs the original error behind every GraphQL error it
 * masks, and a failed query inside a resolver carries the query's parameters
 * in its message, so errors are logged by their safe message and stack only
 */
export const safeYogaLogger: YogaLogger = {
  debug: () => {},
  info: (...args) => console.info(...args),
  warn: (...args) => console.warn(...args.flatMap(toSafeLogArgs)),
  error: (...args) => console.error(...args.flatMap(toSafeLogArgs)),
};
