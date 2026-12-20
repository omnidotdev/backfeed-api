import { describe, expect, test } from "bun:test";

import { constant, makeGrafastSchema, sideEffect } from "grafast";
import { useGrafast } from "grafast/envelop";
import { createYoga } from "graphql-yoga";
import { moderationRefusal } from "lib/moderation";

const CONTENT_REFUSED_MESSAGE =
  "This text didn't pass Omni's content check. Try different wording. If you think this is a mistake, contact support@omni.dev.";

describe("moderationRefusal", () => {
  test("refuses flagged text with CONTENT_REFUSED", () => {
    const error = moderationRefusal({ flagged: true });

    expect(error?.message).toBe(CONTENT_REFUSED_MESSAGE);
    expect(error?.extensions.code).toBe("CONTENT_REFUSED");
  });

  test("allows text that is not flagged", () => {
    expect(moderationRefusal({ flagged: false })).toBeNull();
  });
});

/**
 * Run a mutation whose plan throws from a `sideEffect` (the way the
 * authorization plugins reject a write) through Yoga with default error
 * masking and Grafast, as the server does
 */
const runMutation = async (toThrow: () => Error) => {
  const schema = makeGrafastSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        ok: Boolean
      }
      type Mutation {
        save: Boolean
      }
    `,
    objects: {
      Query: { plans: { ok: () => constant(true) } },
      Mutation: {
        plans: {
          save: () => {
            sideEffect(constant(null), () => {
              throw toThrow();
            });
            return constant(true);
          },
        },
      },
    },
  });

  const yoga = createYoga({ schema, plugins: [useGrafast()], logging: false });
  const response = await yoga.fetch("http://localhost/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "mutation { save }" }),
  });

  return (await response.json()) as {
    errors?: { message: string; extensions?: { code?: string } }[];
  };
};

describe("moderation refusal through Yoga", () => {
  test("reaches the client with its message and code", async () => {
    const { errors } = await runMutation(
      () => moderationRefusal({ flagged: true }) ?? new Error("not refused"),
    );

    expect(errors?.[0]?.message).toBe(CONTENT_REFUSED_MESSAGE);
    expect(errors?.[0]?.extensions?.code).toBe("CONTENT_REFUSED");
  });

  test("unexpected errors stay masked", async () => {
    const { errors } = await runMutation(() => new Error("internal detail"));

    expect(errors?.[0]?.message).toBe("Unexpected error.");
  });
});
