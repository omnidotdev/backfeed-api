import { EXPORTABLE } from "graphile-export/helpers";
import { checkPermission } from "lib/authz";
import { isOrganizationStatusTemplate } from "lib/feedback/defaultStatus";
import { context, sideEffect } from "postgraphile/grafast";
import { wrapPlans } from "postgraphile/utils";

import type { InsertProjectStatusConfig } from "lib/db/schema";
import type { PlanWrapperFn } from "postgraphile/utils";
import type { MutationScope } from "./types";

/**
 * Validate project status config permissions via PDP.
 *
 * - Create: Admin+ on organization, with one of the organization's statuses
 * - Update: Admin+ on organization
 * - Delete: Admin+ on organization
 */
const validatePermissions = (propName: string, scope: MutationScope) =>
  EXPORTABLE(
    (
      context,
      sideEffect,
      checkPermission,
      isOrganizationStatusTemplate,
      propName,
      scope,
    ): PlanWrapperFn =>
      (plan, _, fieldArgs) => {
        const $input = fieldArgs.getRaw(["input", propName]);
        const $observer = context().get("observer");
        const $db = context().get("db");

        sideEffect([$input, $observer, $db], async ([input, observer, db]) => {
          if (!observer) throw new Error("Unauthorized");

          let organizationId: string;

          if (scope === "create") {
            const { projectId, statusTemplateId } =
              input as InsertProjectStatusConfig;

            const project = await db.query.projects.findFirst({
              where: (table, { eq }) => eq(table.id, projectId),
            });

            if (!project) throw new Error("Project not found");

            organizationId = project.organizationId;

            // The status must be the project's own workspace's, or the
            // project's board would show another workspace's status
            const isOwnStatus = await isOrganizationStatusTemplate(db, {
              statusTemplateId,
              organizationId,
            });
            if (!isOwnStatus) throw new Error("Invalid status");
          } else {
            const config = await db.query.projectStatusConfigs.findFirst({
              where: (table, { eq }) => eq(table.id, input),
              with: {
                project: true,
              },
            });

            if (!config) throw new Error("Project status config not found");

            organizationId = config.project.organizationId;
          }

          // Check admin permission via PDP on organization
          const allowed = await checkPermission(
            observer.identityProviderId,
            "organization",
            organizationId,
            "admin",
          );
          if (!allowed) throw new Error("Insufficient permissions");
        });

        return plan();
      },
    [
      context,
      sideEffect,
      checkPermission,
      isOrganizationStatusTemplate,
      propName,
      scope,
    ],
  );

/**
 * Authorization plugin for project status configs.
 *
 * - Create: Admin+ on organization, with one of its statuses
 * - Update: Admin+ on organization
 * - Delete: Admin+ on organization
 */
const ProjectStatusConfigPlugin = wrapPlans({
  Mutation: {
    createProjectStatusConfig: validatePermissions(
      "projectStatusConfig",
      "create",
    ),
    updateProjectStatusConfig: validatePermissions("rowId", "update"),
    deleteProjectStatusConfig: validatePermissions("rowId", "delete"),
  },
});

export default ProjectStatusConfigPlugin;
