import { EXPORTABLE } from "graphile-export/helpers";
import { context, lambda } from "postgraphile/grafast";

import {
  VISIBILITY_CHECKS,
  applyProjectVisibility,
  valueForWorkspace,
} from "./projectVisibility";

import type { OrganizationClaim } from "lib/auth/organizations";
import type {
  PgSelectSingleStep,
  PgSelectStep,
} from "postgraphile/@dataplan/pg";

/** A project's key column, for members of its workspace only */
const workspaceKeyPlan = (column: string) =>
  EXPORTABLE(
    (column, context, lambda, valueForWorkspace) =>
      ($project: PgSelectSingleStep) =>
        lambda(
          [
            $project.get("organization_id"),
            $project.get(column),
            context().get("observer"),
            context().get("organizations"),
          ],
          ([organizationId, key, observer, organizations]) =>
            valueForWorkspace(
              organizationId,
              key,
              observer,
              organizations as OrganizationClaim[] | null,
            ),
          true,
        ),
    [column, context, lambda, valueForWorkspace],
  );

/** Project fields only the workspace reads, by their column */
const WORKSPACE_KEY_COLUMNS: Record<string, string> = {
  inboundEmailKey: "inbound_email_key",
  intakeKey: "intake_key",
};

/**
 * Keep each workspace's data to the workspace.
 *
 * - A private project and everything under it (posts, comments, votes,
 *   reactions, tags, links, status configs, the status timeline, attachments
 *   and references) is readable only by members of the workspace that owns
 *   it; a public project stays readable by anyone, signed in or not
 * - Signals (raw feedback, such as an inbound email's body and sender) and
 *   the clusters built from them are readable only by the workspace, on public
 *   projects too
 * - A project's inbound email and intake keys are null for anyone outside the
 *   workspace: whoever holds one can send into the project's signal inbox
 *
 * Each of those tables gets a `selectAuth` that adds its check to every select
 * Postgraphile builds for it, so root lists, connections, single-row lookups,
 * nested relations, totals and aggregates are all covered without per-field
 * wrappers. Membership is the workspaces the caller's token claims (see
 * `memberOrganizationIds`)
 */
const ProjectVisibilityPlugin: GraphileConfig.Plugin = {
  name: "ProjectVisibilityPlugin",
  version: "0.0.0",
  gather: {
    hooks: {
      pgTables_PgResourceOptions(_info, event) {
        const table = event.pgClass.relname;

        if (
          event.pgClass.getNamespace()?.nspname !== "public" ||
          !Object.hasOwn(VISIBILITY_CHECKS, table)
        ) {
          return;
        }

        event.resourceOptions.selectAuth = EXPORTABLE(
          (applyProjectVisibility, table) => ($select: PgSelectStep) =>
            applyProjectVisibility($select, table),
          [applyProjectVisibility, table],
        );
      },
    },
  },
  schema: {
    hooks: {
      GraphQLObjectType_fields_field(field, build, hookContext) {
        const { fieldName } = hookContext.scope;

        if (
          hookContext.Self.name !== "Project" ||
          !fieldName ||
          !Object.hasOwn(WORKSPACE_KEY_COLUMNS, fieldName)
        ) {
          return field;
        }

        return {
          ...field,
          type: build.graphql.getNullableType(field.type),
          plan: workspaceKeyPlan(WORKSPACE_KEY_COLUMNS[fieldName]),
        };
      },
    },
  },
};

export default ProjectVisibilityPlugin;
