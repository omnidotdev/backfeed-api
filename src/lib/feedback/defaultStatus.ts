/**
 * Default status for new posts.
 *
 * A post created by a non-admin always starts in its project's default status;
 * only admins may file a post straight into another status (e.g. "Planned").
 * The app mirrors this resolution order when preselecting the status, so the
 * two must stay in sync.
 */

import { and, asc, eq } from "drizzle-orm";
import { projectStatusConfigs, statusTemplates } from "lib/db/schema";

import type { dbPool } from "lib/db/db";

type Db = typeof dbPool;

/** Seeded template name used as the fallback default. */
const OPEN_STATUS_NAME = "open";

/**
 * Resolve the status template a new post in `projectId` starts in: the
 * project's enabled `isDefault` config, else the organization's `open`
 * template, else its first template by sort order. Null when the organization
 * has no status templates.
 */
export const resolveDefaultStatusTemplateId = async (
  db: Db,
  params: { projectId: string; organizationId: string },
): Promise<string | null> => {
  const { projectId, organizationId } = params;

  const configs = await db
    .select({
      statusTemplateId: projectStatusConfigs.statusTemplateId,
      isEnabled: projectStatusConfigs.isEnabled,
    })
    .from(projectStatusConfigs)
    .where(
      and(
        eq(projectStatusConfigs.projectId, projectId),
        eq(projectStatusConfigs.isDefault, true),
      ),
    );

  const configured = configs.find((config) => config.isEnabled !== false);
  if (configured) return configured.statusTemplateId;

  const templates = await db
    .select({ id: statusTemplates.id, name: statusTemplates.name })
    .from(statusTemplates)
    .where(eq(statusTemplates.organizationId, organizationId))
    .orderBy(asc(statusTemplates.sortOrder), asc(statusTemplates.createdAt));

  return (
    templates.find((template) => template.name === OPEN_STATUS_NAME)?.id ??
    templates[0]?.id ??
    null
  );
};

/**
 * Whether a status template belongs to `organizationId`, so a post can never
 * point at another organization's status.
 */
export const isOrganizationStatusTemplate = async (
  db: Db,
  params: { statusTemplateId: string; organizationId: string },
): Promise<boolean> => {
  const [template] = await db
    .select({ id: statusTemplates.id })
    .from(statusTemplates)
    .where(
      and(
        eq(statusTemplates.id, params.statusTemplateId),
        eq(statusTemplates.organizationId, params.organizationId),
      ),
    )
    .limit(1);

  return !!template;
};
