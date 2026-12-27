import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { schema as executableSchema } from "generated/graphql/schema.executable";
import { parse, validate } from "graphql";
import { Pool } from "pg";
import { makeSchema } from "postgraphile";
import { execute, hookArgs } from "postgraphile/grafast";

import * as schema from "../db/schema";
import { users } from "../db/schema";

import type { dbPool } from "../db/db";

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * `updateUser` against a real database, through the committed executable schema
 * the server runs: a person edits their own display name and avatar, and
 * nothing the identity provider or the server sets
 */
describe.skipIf(!DATABASE_URL)("updateUser", () => {
  let pool: Pool;
  let db: typeof dbPool;
  let resolvedPreset: unknown;
  let caller: typeof users.$inferSelect;
  let other: typeof users.$inferSelect;

  const mutation = parse(/* GraphQL */ `
    mutation ($rowId: UUID!, $patch: UserPatch!) {
      updateUser(input: { rowId: $rowId, patch: $patch }) {
        user {
          rowId
          name
          avatarUrl
        }
      }
    }
  `);

  const update = async (rowId: string, patch: Record<string, unknown>) => {
    const args = {
      schema: executableSchema,
      document: mutation,
      variableValues: { rowId, patch },
      contextValue: { observer: caller, db },
    };
    await hookArgs(args as never, resolvedPreset as never, {} as never);
    return (await execute(args as never)) as {
      data?: { updateUser: { user: Record<string, unknown> } | null } | null;
      errors?: { message: string }[];
    };
  };

  const stored = async (id: string) => {
    const [row] = await db.select().from(users).where(eq(users.id, id));
    return row;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    db = drizzle({ client: pool, schema, casing: "snake_case" });

    const { default: preset } = await import("lib/config/graphile.config");
    ({ resolvedPreset } = await makeSchema(preset));

    const person = (name: string) => {
      const identityProviderId = crypto.randomUUID();
      return {
        identityProviderId,
        name,
        username: `${name}-${identityProviderId}`,
        email: `${identityProviderId}@example.com`,
      };
    };

    [caller, other] = await db
      .insert(users)
      .values([person("caller"), person("other")])
      .returning();
  });

  afterAll(async () => {
    await db.delete(users).where(inArray(users.id, [caller.id, other.id]));
    await pool.end();
  });

  test("the mutation is valid against the committed schema", () => {
    expect(validate(executableSchema, mutation)).toEqual([]);
  });

  test.each([
    ["email", () => `${crypto.randomUUID()}@example.com`],
    ["username", () => `new-${crypto.randomUUID()}`],
    ["identityProviderId", () => crypto.randomUUID()],
    ["rowId", () => crypto.randomUUID()],
    ["createdAt", () => "2020-01-01T00:00:00.000Z"],
    ["updatedAt", () => "2020-01-01T00:00:00.000Z"],
  ])("refuses %s, and the whole update with it", async (field, value) => {
    const before = await stored(caller.id);

    const result = await update(caller.id, {
      name: "Should not be saved",
      [field]: value(),
    });

    expect(result.errors?.[0]?.message).toContain(
      `Field "${field}" is not defined by type "UserPatch"`,
    );
    expect(await stored(caller.id)).toEqual(before);
  });

  test("still saves the caller's own name and avatar", async () => {
    const before = await stored(caller.id);
    const patch = { name: "Ada", avatarUrl: "https://example.com/ada.png" };

    const result = await update(caller.id, patch);

    expect(result.errors).toBeUndefined();
    expect(result.data?.updateUser?.user).toEqual({
      rowId: caller.id,
      ...patch,
    });
    expect(await stored(caller.id)).toEqual({ ...before, ...patch });
  });

  test("still refuses to update another user", async () => {
    const before = await stored(other.id);

    const result = await update(other.id, { name: "Renamed" });

    expect(result.errors).toHaveLength(1);
    expect(await stored(other.id)).toEqual(before);
  });
});
