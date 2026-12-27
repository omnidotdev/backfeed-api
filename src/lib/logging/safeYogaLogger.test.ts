import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";

import { DrizzleQueryError } from "drizzle-orm";
import { createSchema, createYoga } from "graphql-yoga";

import safeYogaLogger from "./safeYogaLogger";

const PRIVATE = "private@example.com";

/** Ask a server whose resolver throws `error`, and return its answer and log */
const ask = async (error: unknown) => {
  const consoleError = spyOn(console, "error").mockImplementation(() => {});
  const yoga = createYoga({
    schema: createSchema({
      typeDefs: "type Query { field: String }",
      resolvers: {
        Query: {
          field: () => {
            throw error;
          },
        },
      },
    }),
    logging: safeYogaLogger,
  });

  const response = await yoga.fetch("http://localhost/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "{ field }" }),
  });

  return {
    body: await response.text(),
    log: consoleError.mock.calls.flat().map(String).join("\n"),
  };
};

afterEach(() => {
  mock.restore();
});

describe("safeYogaLogger", () => {
  test("logs what a masked error is and where it came from, never its message", async () => {
    const { body, log } = await ask(
      new DrizzleQueryError(
        'insert into "user" ("email") values ($1)',
        [PRIVATE],
        Object.assign(new Error(`invalid input: ${PRIVATE}`), {
          code: "22P02",
        }),
      ),
    );

    expect(body).not.toContain(PRIVATE);
    expect(log).toContain("(cause=22P02)");
    expect(log).toMatch(/\n\s+at /);
    expect(log).not.toContain(PRIVATE);
    expect(log).not.toContain("insert into");
  });

  test("never logs a thrown value that is not an error", async () => {
    expect((await ask(PRIVATE)).log).not.toContain(PRIVATE);
  });
});
