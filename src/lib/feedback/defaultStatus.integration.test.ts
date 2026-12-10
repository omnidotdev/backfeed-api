import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../db/schema";
import { projectStatusConfigs, projects, statusTemplates } from "../db/schema";
import {
  isOrganizationStatusTemplate,
  resolveDefaultStatusTemplateId,
} from "./defaultStatus";

import type { dbPool } from "../db/db";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("default status (db integration)", () => {
  const runId = crypto.randomUUID();
  const organizationId = crypto.randomUUID();
  const otherOrganizationId = crypto.randomUUID();

  let pool: Pool;
  let db: typeof dbPool;
  let projectId: string;
  let reviewId: string;
  let openId: string;
  let plannedId: string;
  let foreignId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    db = drizzle({ client: pool, schema, casing: "snake_case" });

    const [project] = await db
      .insert(projects)
      .values({ organizationId, name: "Default", slug: `default-${runId}` })
      .returning();
    projectId = project.id;

    const [review, open, planned, foreign] = await db
      .insert(statusTemplates)
      .values([
        {
          organizationId,
          name: "under_review",
          displayName: "Under Review",
          sortOrder: 0,
        },
        { organizationId, name: "open", displayName: "Open", sortOrder: 1 },
        {
          organizationId,
          name: "planned",
          displayName: "Planned",
          sortOrder: 2,
        },
        {
          organizationId: otherOrganizationId,
          name: "open",
          displayName: "Open",
          sortOrder: 0,
        },
      ])
      .returning();
    reviewId = review.id;
    openId = open.id;
    plannedId = planned.id;
    foreignId = foreign.id;
  });

  afterAll(async () => {
    // deleting the project cascades its status configs
    await db
      .delete(projects)
      .where(eq(projects.organizationId, organizationId));
    for (const orgId of [organizationId, otherOrganizationId])
      await db
        .delete(statusTemplates)
        .where(eq(statusTemplates.organizationId, orgId));
    await pool.end();
  });

  test("falls back to the open template without a project default", async () => {
    expect(
      await resolveDefaultStatusTemplateId(db, { projectId, organizationId }),
    ).toBe(openId);
  });

  test("ignores a disabled project default", async () => {
    await db.insert(projectStatusConfigs).values({
      projectId,
      statusTemplateId: plannedId,
      isDefault: true,
      isEnabled: false,
    });

    expect(
      await resolveDefaultStatusTemplateId(db, { projectId, organizationId }),
    ).toBe(openId);
  });

  test("prefers the project's enabled default config", async () => {
    await db
      .update(projectStatusConfigs)
      .set({ isEnabled: true })
      .where(eq(projectStatusConfigs.projectId, projectId));

    expect(
      await resolveDefaultStatusTemplateId(db, { projectId, organizationId }),
    ).toBe(plannedId);
  });

  test("falls back to the first template when there is no open template", async () => {
    await db
      .delete(projectStatusConfigs)
      .where(eq(projectStatusConfigs.projectId, projectId));
    await db.delete(statusTemplates).where(eq(statusTemplates.id, openId));

    expect(
      await resolveDefaultStatusTemplateId(db, { projectId, organizationId }),
    ).toBe(reviewId);
  });

  test("only accepts the organization's own status templates", async () => {
    expect(
      await isOrganizationStatusTemplate(db, {
        statusTemplateId: plannedId,
        organizationId,
      }),
    ).toBe(true);
    expect(
      await isOrganizationStatusTemplate(db, {
        statusTemplateId: foreignId,
        organizationId,
      }),
    ).toBe(false);
  });
});
