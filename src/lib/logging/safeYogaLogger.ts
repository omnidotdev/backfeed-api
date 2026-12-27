import { GraphQLError } from "graphql";
import describeError, { stackFrames } from "lib/logging/describeError";

import type { YogaLogger } from "graphql-yoga";

/** The error behind a GraphQL error, whose message and stack it repeats */
const originalOf = (error: unknown): unknown => {
  let current = error;

  while (current instanceof GraphQLError && current.originalError)
    current = current.originalError;

  return current;
};

/** What Yoga logs, with an error reduced to what it is and where it came from */
const toSafeArg = (arg: unknown): unknown => {
  if (!(arg instanceof Error)) return arg;

  const original = originalOf(arg);
  return [describeError(original), ...stackFrames(original)].join("\n");
};

/**
 * Yoga's logger. Yoga logs the original of every error it masks, whose message
 * can repeat the request's data (a failed query's parameters), so errors are
 * logged without their messages
 */
const safeYogaLogger: YogaLogger = {
  debug: () => {},
  info: (...args) => console.info(...args.map(toSafeArg)),
  warn: (...args) => console.warn(...args.map(toSafeArg)),
  error: (...args) => console.error(...args.map(toSafeArg)),
};

export default safeYogaLogger;
