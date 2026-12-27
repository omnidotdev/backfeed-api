import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { useGenericAuth } from "@envelop/generic-auth";
import { createAccessTokenVerifier } from "@omnidotdev/providers/graphql";
import { createSchema, createYoga } from "graphql-yoga";

import { createResolveUser } from "./authentication.plugin";

import type { GraphQLSchema } from "graphql";
import type { Plugin } from "graphql-yoga";

/**
 * Only a refused token or a deleted account reads as signed out. When the
 * token or its user cannot be looked up, the request fails as unavailable
 * instead, so the app keeps the session
 */

const SECRET = "private-detail";

const SIGNED_OUT = { status: 200, signedIn: false };

const OUTAGE = {
  status: 503,
  signedIn: undefined,
  code: "SERVICE_UNAVAILABLE",
  message: "We couldn't confirm your session. Try again in a moment.",
};

const schema: GraphQLSchema = createSchema({
  typeDefs: "type Query { signedIn: Boolean }",
  resolvers: {
    Query: {
      signedIn: (_: unknown, __: unknown, context: { observer: unknown }) =>
        !!context.observer,
    },
  },
});

/** A database with no user row yet, holding the account's deletion if `deleted` */
const database = (deleted = false) => {
  const tx = {
    execute: async () => ({ rows: [{ isolation: "read committed" }] }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (deleted ? [{ identityHash: "hash" }] : []),
        }),
      }),
    }),
    update: () => ({
      set: () => ({ where: () => ({ returning: async () => [] }) }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => [{ id: "row-1" }],
        }),
      }),
    }),
  };

  return { ...tx, transaction: (run: (t: typeof tx) => unknown) => run(tx) };
};

const failingDatabase = {
  update: () => {
    throw new Error(SECRET);
  },
};

const signedIn = async () =>
  Response.json({ sub: crypto.randomUUID(), email: "user@example.dev" });
const answering = (status: number) => async () =>
  new Response(null, { status });

/** Send a request, with userinfo answering `userinfo` for its token */
const ask = async (
  userinfo: () => Promise<Response>,
  {
    db = database(),
    headers = { authorization: `Bearer ${crypto.randomUUID()}` },
  }: { db?: unknown; headers?: Record<string, string> } = {},
) => {
  const verifier = createAccessTokenVerifier({
    authBaseUrl: "https://identity.test",
    mode: "log",
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetch: userinfo as unknown as typeof fetch,
  });
  const yoga = createYoga({
    schema,
    logging: false,
    plugins: [
      useGenericAuth({
        contextFieldName: "observer",
        resolveUserFn: createResolveUser(
          async (token) => (await verifier.verify(token)).claims,
        ),
        mode: "resolve-only",
      }) as Plugin,
    ],
    context: ({ request }) => ({ request, db }),
  });
  const response = await yoga.fetch("http://localhost/graphql", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ query: "{ signedIn }" }),
  });
  const { data, errors } = (await response.json()) as {
    data?: { signedIn: boolean } | null;
    errors?: { message: string; extensions?: { code?: string } }[];
  };

  return {
    status: response.status,
    signedIn: data?.signedIn,
    code: errors?.[0]?.extensions?.code,
    message: errors?.[0]?.message,
  };
};

let logged: string[];
let restore: (() => void)[];

beforeEach(() => {
  logged = [];
  restore = (["error", "warn"] as const).map((level) => {
    const spy = spyOn(console, level).mockImplementation((...args) => {
      logged.push(args.map(String).join(" "));
    });
    return () => spy.mockRestore();
  });
});

afterEach(() => {
  for (const undo of restore) undo();
});

describe("a session", () => {
  test("signs in a verified token", async () => {
    expect(await ask(signedIn)).toMatchObject({ status: 200, signedIn: true });
  });

  test("reads no token, a refused token and a deleted account as signed out", async () => {
    // without a token nothing is looked up, so an outage changes nothing
    expect(await ask(answering(503), { headers: {} })).toMatchObject(
      SIGNED_OUT,
    );
    expect(await ask(answering(401))).toMatchObject(SIGNED_OUT);
    expect(await ask(answering(403))).toMatchObject(SIGNED_OUT);
    expect(await ask(signedIn, { db: database(true) })).toMatchObject(
      SIGNED_OUT,
    );
  });

  test("fails as unavailable when the identity provider cannot answer", async () => {
    expect(await ask(answering(503))).toEqual(OUTAGE);
    expect(await ask(answering(429))).toEqual(OUTAGE);
  });

  test("fails as unavailable when the user lookup fails", async () => {
    expect(await ask(signedIn, { db: failingDatabase })).toEqual(OUTAGE);
    expect(logged.join("\n")).toContain("[Auth]");
    expect(logged.join("\n")).not.toContain(SECRET);
  });
});
