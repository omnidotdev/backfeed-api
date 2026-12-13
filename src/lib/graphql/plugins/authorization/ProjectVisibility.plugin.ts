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

/** A project's inbound email key, for members of its workspace only */
const inboundEmailKeyPlan = EXPORTABLE(
  (context, lambda, valueForWorkspace) => ($project: PgSelectSingleStep) =>
    lambda(
      [
        $project.get("organization_id"),
        $project.get("inbound_email_key"),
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
  [context, lambda, valueForWorkspace],
);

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
 * - A project's inbound email key is null for anyone outside the workspace:
 *   whoever holds it can send email into the project's signal inbox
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
        if (
          hookContext.Self.name !== "Project" ||
          hookContext.scope.fieldName !== "inboundEmailKey"
        ) {
          return field;
        }

        return {
          ...field,
          type: build.graphql.getNullableType(field.type),
          plan: inboundEmailKeyPlan,
        };
      },
    },
  },
};

export default ProjectVisibilityPlugin;
