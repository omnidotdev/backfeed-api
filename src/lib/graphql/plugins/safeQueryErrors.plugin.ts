import { DrizzleQueryError } from "drizzle-orm";
import { GraphQLError } from "graphql";
import { handleStreamOrSingleExecutionResult } from "graphql-yoga";
import { logSafeError } from "lib/logging/logSafeError";

import type { Plugin } from "graphql-yoga";

/** A GraphQL error restated by its failed query's driver error, if it has one */
const toSafeError = (error: GraphQLError): GraphQLError => {
  if (!(error.originalError instanceof DrizzleQueryError)) return error;

  const message = logSafeError(error.originalError);
  const { cause } = error.originalError;

  return new GraphQLError(message, {
    nodes: error.nodes,
    source: error.source,
    positions: error.positions,
    path: error.path,
    // The driver error rather than the query error: a GraphQL error takes its
    // original error's stack, and a query error's stack opens with its message
    originalError: cause instanceof Error ? cause : new Error(message),
    extensions: error.extensions,
  });
};

/**
 * Restate a failed query's GraphQL error by its driver error, since the query
 * error's message carries the query's parameters. `useOpenTelemetry` records
 * errors into the trace, and Yoga logs the errors it masks, both before
 * masking, so register this ahead of `useOpenTelemetry`. Clients still get the
 * masked error
 */
const useSafeQueryErrors = (): Plugin => ({
  onExecute: () => ({
    onExecuteDone: (payload) =>
      handleStreamOrSingleExecutionResult(payload, ({ result, setResult }) => {
        if (
          !result.errors?.some(
            (error) => error.originalError instanceof DrizzleQueryError,
          )
        )
          return;

        setResult({ ...result, errors: result.errors.map(toSafeError) });
      }),
  }),
});

export default useSafeQueryErrors;
