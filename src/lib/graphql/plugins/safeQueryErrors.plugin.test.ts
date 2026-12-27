import { describe, expect, test } from "bun:test";

import { DrizzleQueryError } from "drizzle-orm";
import { createSchema, createYoga } from "graphql-yoga";

import useSafeQueryErrors from "./safeQueryErrors.plugin";

import type { GraphQLError } from "graphql";
import type { Plugin } from "graphql-yoga";

describe("useSafeQueryErrors", () => {
  test("restates an unexpected error before later plugins see it", async () => {
    const seen: GraphQLError[] = [];

    // Stands in for `useOpenTelemetry`, which records errors at this point
    const recorder: Plugin = {
      onExecute: () => ({
        onExecuteDone: ({ result }) => {
          if ("errors" in result) seen.push(...(result.errors ?? []));
        },
      }),
    };

    const yoga = createYoga({
      schema: createSchema({
        typeDefs: "type Query { key: String }",
        resolvers: {
          Query: {
            key: () => {
              throw new DrizzleQueryError(
                'insert into "post" ("title") values ($1)',
                ["Private draft"],
                Object.assign(new Error("deadlock detected"), {
                  code: "40P01",
                }),
              );
            },
          },
        },
      }),
      logging: false,
      plugins: [useSafeQueryErrors(), recorder],
    });

    const response = await yoga.fetch("http://localhost/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "{ key }" }),
    });
    const body = await response.text();

    expect(seen.map((error) => error.message)).toEqual([
      expect.stringContaining("(cause=40P01)"),
    ]);
    expect(JSON.stringify(seen)).not.toContain("Private draft");
    expect(seen.map((error) => error.stack).join()).not.toContain(
      "Private draft",
    );
    expect(body).not.toContain("Private draft");
  });
});
