import { GraphQLError } from "graphql";
import { handleStreamOrSingleExecutionResult } from "graphql-yoga";
import describeError, { stackFrames } from "lib/logging/describeError";

import type { Plugin } from "graphql-yoga";

/** Whether an error was not raised for the caller, so its message may carry data */
const isUnexpected = ({ originalError }: GraphQLError): boolean =>
  !!originalError && !(originalError instanceof GraphQLError);

/** An unexpected error's GraphQL error, saying what it is but not its message */
const toSafeError = (error: GraphQLError): GraphQLError => {
  if (!isUnexpected(error)) return error;

  const { originalError } = error;
  const message = describeError(originalError);
  const safe = new GraphQLError(message, {
    nodes: error.nodes,
    source: error.source,
    positions: error.positions,
    path: error.path,
    // Kept for Yoga, which masks the error and logs what the original is
    originalError,
    extensions: error.extensions,
  });
  // A GraphQL error takes its original's stack, which opens with the message
  safe.stack = [message, ...stackFrames(originalError)].join("\n");

  return safe;
};

/**
 * Restate unexpected errors without their messages, which can carry a failed
 * query's parameters. `useOpenTelemetry` records errors into the trace before
 * Yoga masks them, so register this ahead of it. Clients still get the masked
 * error
 */
const useSafeQueryErrors = (): Plugin => ({
  onExecute: () => ({
    onExecuteDone: (payload) =>
      handleStreamOrSingleExecutionResult(payload, ({ result, setResult }) => {
        if (!result.errors?.some(isUnexpected)) return;

        setResult({ ...result, errors: result.errors.map(toSafeError) });
      }),
  }),
});

export default useSafeQueryErrors;
