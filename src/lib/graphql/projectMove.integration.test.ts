import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { parse } from "graphql";
import { Pool } from "pg";
import { makeSchema } from "postgraphile";
import { execute, hookArgs } from "postgraphile/grafast";

import * as schema from "../db/schema";
import { projects, users } from "../db/schema";

import type { GraphQLSchema } from "graphql";
import type { dbPool } from "../db/db";

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * A project never changes workspace through updateProject.
 *
 * The update permission check ran against the project's CURRENT workspace
 * only, while the patch accepted a new `organizationId`, so an admin of one
 * workspace could move projects into any other workspace (one they are not a
 * member of) and pool projects there past its project limit. This builds the
 * real preset against the test database and executes as a signed-in user
 */
describe.skipIf(!DATABASE_URL)(
  "updateProject workspace move (db integration)",
  () => {
    const runId = crypto.randomUUID();
    const sourceOrganizationId = crypto.randomUUID();
    const destinationOrganizationId = crypto.randomUUID();

    let pool: Pool;
    let db: typeof dbPool;
    let gqlSchema: GraphQLSchema;
    let resolvedPreset: unknown;
    let caller: typeof users.$inferSelect;
    let projectId: string;

    const run = async (query: string, variables: Record<string, unknown>) => {
      const args = {
        schema: gqlSchema,
        document: parse(query),
        variableValues: variables,
        contextValue: { observer: caller, db },
      };
      await hookArgs(args as never, resolvedPreset as never, {} as never);
      return (await execute(args as never)) as {
        data?: Record<string, unknown> | null;
        errors?: { message: string }[];
      };
    };

    const UPDATE_PROJECT = /* GraphQL */ `
    mutation ($rowId: UUID!, $patch: ProjectPatch!) {
      updateProject(input: { rowId: $rowId, patch: $patch }) {
        project { rowId name organizationId }
      }
    }
  `;

    const currentProject = async () => {
      const [row] = await db
        .select({
          name: projects.name,
          organizationId: projects.organizationId,
        })
        .from(projects)
        .where(eq(projects.id, projectId));

      return row;
    };

    beforeAll(async () => {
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
          email: `move-caller-${runId}@example.com`,
        })
        .returning();

      const [project] = await db
        .insert(projects)
        .values({
          organizationId: sourceOrganizationId,
          name: "Board",
          slug: `move-board-${runId}`,
        })
        .returning();
      projectId = project.id;
    });

    afterAll(async () => {
      await db
        .delete(projects)
        .where(
          inArray(projects.organizationId, [
            sourceOrganizationId,
            destinationOrganizationId,
          ]),
        );
      await db.delete(users).where(eq(users.id, caller.id));
      await pool.end();
    });

    test("moving a project to another workspace is refused", async () => {
      const result = await run(UPDATE_PROJECT, {
        rowId: projectId,
        patch: { organizationId: destinationOrganizationId, name: "Moved" },
      });

      expect(result.errors?.[0]?.message).toBe(
        "Projects cannot be moved to another workspace",
      );
      // Nothing in the patch is applied, the workspace least of all
      expect(await currentProject()).toEqual({
        name: "Board",
        organizationId: sourceOrganizationId,
      });
    });

    test("a patch that repeats the current workspace is allowed", async () => {
      const result = await run(UPDATE_PROJECT, {
        rowId: projectId,
        patch: { organizationId: sourceOrganizationId, name: "Same workspace" },
      });

      expect(result.errors).toBeUndefined();
      expect(await currentProject()).toEqual({
        name: "Same workspace",
        organizationId: sourceOrganizationId,
      });
    });

    test("an ordinary update is unaffected", async () => {
      const result = await run(UPDATE_PROJECT, {
        rowId: projectId,
        patch: { name: "Renamed" },
      });

      expect(result.errors).toBeUndefined();
      expect(await currentProject()).toEqual({
        name: "Renamed",
        organizationId: sourceOrganizationId,
      });
    });

    test("creating a project is unaffected", async () => {
      const result = await run(
        /* GraphQL */ `
          mutation ($input: CreateProjectInput!) {
            createProject(input: $input) { project { rowId organizationId } }
          }
        `,
        {
          input: {
            project: {
              organizationId: destinationOrganizationId,
              name: "New board",
              slug: `move-new-${runId}`,
            },
          },
        },
      );

      expect(result.errors).toBeUndefined();
      const rows = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.organizationId, destinationOrganizationId));
      expect(rows).toHaveLength(1);
    });
  },
);
