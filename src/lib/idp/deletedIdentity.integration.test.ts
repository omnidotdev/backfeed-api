/**
 * Deleted accounts, against a real Postgres (requires DATABASE_URL): once
 * `user.deleted` arrives, sign-in (the only path that creates a user) never
 * brings the account back, whichever side of a race commits first.
 * Gatekeeper's token check is faked; the webhook, the user resolver and every
 * write are the real ones
 */

import { afterAll, describe, expect, mock, spyOn, test } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";

import { useGenericAuth } from "@envelop/generic-auth";
import {
  deletedIdentityContractMismatches,
  deletedIdentityHash,
} from "@omnidotdev/providers/deleted-identity";
import { eq, inArray, sql } from "drizzle-orm";
import { printSchema } from "graphql";
import { createSchema, createYoga } from "graphql-yoga";

const SECRET = "test-idp-deleted-identity-secret";

const actualEnvConfig = await import("lib/config/env.config");
mock.module("lib/config/env.config", () => ({
  ...actualEnvConfig,
  AUTH_WEBHOOK_SECRET: SECRET,
}));

/** The faked token check: a token is `<subject>|<email>`, always valid */
const verify = async (token: string) => {
  const [sub, email] = token.split("|");
  return { sub, email, name: "Test Person" };
};

const { dbPool } = await import("lib/db/db");
const { deletedIdentityTable, users } = await import("lib/db/schema");
const { createResolveUser } = await import(
  "lib/graphql/plugins/authentication.plugin"
);
const { default: idpWebhook } = await import("./webhooks");
const { schema } = await import("generated/graphql/schema.executable");

/** Every identity a test touched, cleaned up at the end */
const identities: string[] = [];

const newIdentity = () => {
  const id = randomUUID();
  identities.push(id);
  return id;
};

const emailOf = (identity: string) => `${identity}@example.com`;

/** Sign in through the auth plugin; the local user id, or null when refused */
const yoga = createYoga({
  logging: false,
  context: ({ request }) => ({ request, db: dbPool }),
  plugins: [
    useGenericAuth({
      contextFieldName: "observer",
      resolveUserFn: createResolveUser(verify as never) as never,
      mode: "resolve-only",
    }) as never,
  ],
  schema: createSchema({
    typeDefs: "type Query { observerId: String }",
    resolvers: {
      Query: {
        observerId: (_root, _args, ctx) =>
          (ctx as unknown as { observer?: { id: string } }).observer?.id ??
          null,
      },
    },
  }),
});

const signIn = async (identity: string, email = emailOf(identity)) => {
  const response = await yoga.fetch("http://localhost/graphql", {
    method: "POST",
    headers: {
      authorization: `Bearer ${identity}|${email}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ query: "{ observerId }" }),
  });
  const body = (await response.json()) as {
    data?: { observerId: string | null };
    errors?: unknown;
  };
  return {
    status: response.status,
    errors: body.errors,
    userId: body.data?.observerId ?? null,
  };
};

/** Deliver a signed `user.deleted` */
const deleteAccount = async (userId: string) => {
  const body = JSON.stringify({
    eventType: "user.deleted",
    userId,
    deletedAt: "2026-12-26T00:00:00.000Z",
    timestamp: "2026-12-26T00:00:00.000Z",
  });
  return (
    await idpWebhook.handle(
      new Request("http://localhost/webhooks/idp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-idp-event": "user.deleted",
          "x-idp-signature": createHmac("sha256", SECRET)
            .update(body)
            .digest("hex"),
        },
        body,
      }),
    )
  ).status;
};

const usersOf = (identity: string) =>
  dbPool.select().from(users).where(eq(users.identityProviderId, identity));

const recordsOf = (identity: string) =>
  dbPool
    .select()
    .from(deletedIdentityTable)
    .where(
      eq(deletedIdentityTable.identityHash, deletedIdentityHash(identity)),
    );

/** Wait until a statement is blocked on a lock of this type */
const waitForBlocked = async (locktype: "advisory" | "transactionid") => {
  for (let i = 0; i < 200; i++) {
    const { rows } = await dbPool.execute(
      sql`select 1 from pg_locks where not granted and locktype = ${locktype}`,
    );
    if (rows.length > 0) return;
    await Bun.sleep(10);
  }
  throw new Error(`nothing blocked on a ${locktype} lock`);
};

afterAll(async () => {
  await dbPool
    .delete(users)
    .where(inArray(users.identityProviderId, identities));
  await dbPool.delete(deletedIdentityTable).where(
    inArray(
      deletedIdentityTable.identityHash,
      identities.map((id) => deletedIdentityHash(id)),
    ),
  );
});

describe("deleted identity table", () => {
  test("matches the contract the shared guard reads and writes", () => {
    expect(deletedIdentityContractMismatches(deletedIdentityTable)).toEqual([]);
  });

  test("stays out of the GraphQL schema", () => {
    expect(schema.getType("DeletedIdentity")).toBeUndefined();
    expect(printSchema(schema)).not.toMatch(/deletedIdentit/i);
  });
});

describe("sign-in", () => {
  test("is refused after the account's deletion, and creates no user", async () => {
    const identity = newIdentity();
    expect((await signIn(identity)).userId).not.toBeNull();

    expect(await deleteAccount(identity)).toBe(200);
    expect(await usersOf(identity)).toHaveLength(0);

    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      // Unauthenticated, not an error, and nothing logged names the person
      expect(await signIn(identity)).toEqual({
        status: 200,
        errors: undefined,
        userId: null,
      });
      const lines = [...warn.mock.calls, ...error.mock.calls]
        .map((args) => args.map(String).join(" "))
        .filter((line) => line.includes("[Auth]"));
      expect(lines).toEqual([
        "[Auth] Sign-in refused: the account was deleted",
      ]);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
    expect(await usersOf(identity)).toHaveLength(0);
  });

  test("still works for another account, new or returning", async () => {
    await deleteAccount(newIdentity());

    const identity = newIdentity();
    const first = await signIn(identity);
    expect(first.userId).not.toBeNull();

    // A returning user keeps their row, with their profile refreshed
    const email = `renamed-${identity}@example.com`;
    expect((await signIn(identity, email)).userId).toBe(first.userId);
    expect((await usersOf(identity)).map((row) => row.email)).toEqual([email]);
  });

  test("waits for a deletion in progress, then is refused", async () => {
    const identity = newIdentity();
    const { deleteAccountUser } = await import("./deleteAccountUser");

    let commit = () => {};
    const held = new Promise<void>((resolve) => {
      commit = resolve;
    });
    let deleted = () => {};
    const deletionDone = new Promise<void>((resolve) => {
      deleted = resolve;
    });
    const deletion = dbPool.transaction(async (tx) => {
      // A savepoint of the held transaction, so nothing is committed yet
      await deleteAccountUser(tx as unknown as typeof dbPool, identity);
      deleted();
      await held;
    });
    await deletionDone;

    const signingIn = signIn(identity);
    await waitForBlocked("advisory");
    commit();
    await deletion;

    expect((await signingIn).userId).toBeNull();
    expect(await usersOf(identity)).toHaveLength(0);
  });

  test("that got in first is deleted by the deletion that waited", async () => {
    const identity = newIdentity();
    const blocker = newIdentity();

    // Holds the email the sign-in inserts, so it stops mid-insert while it
    // holds the identity lock
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inserted = () => {};
    const blocking = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    const blockingInsert = dbPool
      .transaction(async (tx) => {
        await tx.insert(users).values({
          identityProviderId: blocker,
          name: "Blocker",
          email: emailOf(identity),
        });
        inserted();
        await held;
        throw new Error("rollback");
      })
      .catch(() => undefined);
    await blocking;

    const signingIn = signIn(identity);
    await waitForBlocked("transactionid");
    const deletion = deleteAccount(identity);
    await waitForBlocked("advisory");
    release();
    await blockingInsert;

    expect((await signingIn).userId).not.toBeNull();
    expect(await deletion).toBe(200);
    expect(await usersOf(identity)).toHaveLength(0);
    expect((await signIn(identity)).userId).toBeNull();
  });
});

describe("user.deleted", () => {
  test("is idempotent", async () => {
    const identity = newIdentity();
    await signIn(identity);

    expect(await deleteAccount(identity)).toBe(200);
    const recorded = await recordsOf(identity);
    expect(recorded).toHaveLength(1);

    expect(await deleteAccount(identity)).toBe(200);
    expect(await recordsOf(identity)).toEqual(recorded);
  });

  test("records an account Backfeed never saw", async () => {
    const identity = newIdentity();

    expect(await deleteAccount(identity)).toBe(200);
    expect(await recordsOf(identity)).toHaveLength(1);
    expect((await signIn(identity)).userId).toBeNull();
    expect(await usersOf(identity)).toHaveLength(0);
  });

  test("records an id that is not a uuid", async () => {
    const identity = `account_${randomUUID()}`;

    expect(await deleteAccount(identity)).toBe(200);
    expect(await recordsOf(identity)).toHaveLength(1);
    await dbPool
      .delete(deletedIdentityTable)
      .where(
        eq(deletedIdentityTable.identityHash, deletedIdentityHash(identity)),
      );
  });
});
