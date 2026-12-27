import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { parse } from "graphql";
import { isAuthzEnabled } from "lib/authz";
import { Pool } from "pg";
import { makeSchema } from "postgraphile";
import { execute, hookArgs } from "postgraphile/grafast";

import * as schema from "../db/schema";
import { projects, users } from "../db/schema";

import type { GraphQLSchema } from "graphql";
import type { dbPool } from "../db/db";

const DATABASE_URL = process.env.DATABASE_URL;

const WARDEN = "https://warden.test";

type Tuple = { user: string; relation: string; object: string };

/**
 * Creating a project writes its workspace tuples to Warden, and deleting it
 * removes the project's link.
 *
 * The authorization provider is built once at module load from
 * `AUTHZ_API_URL`, so when the suite runs without it this file re-runs itself
 * in a child process that has it set, against a Warden double
 */
describe.skipIf(!DATABASE_URL)("project tuple sync (db integration)", () => {
  if (!isAuthzEnabled()) {
    test("passes with tuple sync enabled", () => {
      const env: Record<string, string | undefined> = {
        ...process.env,
        AUTHZ_API_URL: WARDEN,
        AUTHZ_SERVICE_KEY: "service-key",
      };
      // Route every tuple write straight to the Warden double
      delete env.VORTEX_API_URL;
      delete env.VORTEX_AUTHZ_WEBHOOK_SECRET;

      const child = Bun.spawnSync(
        [process.execPath, "test", import.meta.path],
        { cwd: process.cwd(), env, stdout: "pipe", stderr: "pipe" },
      );

      if (child.exitCode !== 0) console.error(child.stderr.toString());
      expect(child.exitCode).toBe(0);
    }, 60_000);

    return;
  }

  const runId = crypto.randomUUID();
  const organizationId = crypto.randomUUID();

  let pool: Pool;
  let db: typeof dbPool;
  let gqlSchema: GraphQLSchema;
  let resolvedPreset: unknown;
  let caller: typeof users.$inferSelect;

  const written: Tuple[] = [];
  const deleted: Tuple[] = [];
  const realFetch = globalThis.fetch;

  const run = async (query: string, variables: Record<string, unknown>) => {
    const args = {
      schema: gqlSchema,
      document: parse(query),
      variableValues: variables,
      contextValue: { observer: caller, db },
    };
    await hookArgs(args as never, resolvedPreset as never, {} as never);
    return (await execute(args as never)) as {
      data?: {
        createProject?: { project?: { rowId: string } } | null;
      } | null;
      errors?: unknown[];
    };
  };

  // Warden links a project to its workspace, and the workspace (whose id is
  // the organization id) to the organization
  const workspaceTuple: Tuple = {
    user: `organization:${organizationId}`,
    relation: "organization",
    object: `workspace:${organizationId}`,
  };
  const projectTuple = (projectId: string): Tuple => ({
    user: `workspace:${organizationId}`,
    relation: "workspace",
    object: `project:${projectId}`,
  });

  beforeAll(async () => {
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (!url.startsWith(WARDEN)) return realFetch(input, init);

      if (url === `${WARDEN}/tuples`) {
        const { tuples } = JSON.parse(String(init?.body)) as {
          tuples: Tuple[];
        };
        (init?.method === "DELETE" ? deleted : written).push(...tuples);
      }

      return Response.json({ allowed: true });
    }) as typeof fetch;

    pool = new Pool({ connectionString: DATABASE_URL });
    db = drizzle({ client: pool, schema, casing: "snake_case" });

    const { default: preset } = await import("lib/config/graphile.config");
    const built = await makeSchema(preset);
    gqlSchema = built.schema;
    resolvedPreset = built.resolvedPreset;

    [caller] = await db
      .insert(users)
      .values({
        identityProviderId: crypto.randomUUID(),
        name: "Caller",
        email: `sync-caller-${runId}@example.com`,
      })
      .returning();
  }, 60_000);

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await db
      .delete(projects)
      .where(eq(projects.organizationId, organizationId));
    await db.delete(users).where(eq(users.id, caller.id));
    await pool.end();
  });

  test("creating a project writes its tuple", async () => {
    const result = await run(
      /* GraphQL */ `
        mutation ($input: CreateProjectInput!) {
          createProject(input: $input) { project { rowId } }
        }
      `,
      {
        input: {
          project: { organizationId, name: "Board", slug: `sync-${runId}` },
        },
      },
    );

    expect(result.errors).toBeUndefined();
    const projectId = result.data?.createProject?.project?.rowId as string;
    expect(written).toContainEqual(workspaceTuple);
    expect(written).toContainEqual(projectTuple(projectId));
  });

  test("deleting a project removes its tuple", async () => {
    const [project] = await db
      .insert(projects)
      .values({ organizationId, name: "Old board", slug: `sync-old-${runId}` })
      .returning();

    const result = await run(
      /* GraphQL */ `
        mutation ($rowId: UUID!) {
          deleteProject(input: { rowId: $rowId }) { clientMutationId }
        }
      `,
      { rowId: project.id },
    );

    expect(result.errors).toBeUndefined();
    expect(deleted).toContainEqual(projectTuple(project.id));
    // The workspace link is shared by the workspace's other projects
    expect(deleted).not.toContainEqual(workspaceTuple);
  });
});
