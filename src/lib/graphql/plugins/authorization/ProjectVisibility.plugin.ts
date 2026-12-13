import { EXPORTABLE } from "graphile-export/helpers";

import {
  PROJECT_SCOPED_TABLES,
  applyProjectVisibility,
} from "./projectVisibility";

import type { PgSelectStep } from "postgraphile/@dataplan/pg";

/**
 * Enforce `project.is_public` on reads. A private project and everything under
 * it (posts, comments, votes, reactions, tags, links, status configs, the
 * status timeline, attachments, signals and clusters) is readable only by
 * members of the workspace that owns it; a public project stays readable by
 * anyone, signed in or not.
 *
 * Each project-scoped table gets a `selectAuth` that adds the visibility check
 * to every select Postgraphile builds for it, so root lists, connections,
 * single-row lookups, nested relations, totals and aggregates are all covered
 * without per-field wrappers. Membership is the workspaces the caller's token
 * claims (see `memberOrganizationIds`)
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
          !Object.hasOwn(PROJECT_SCOPED_TABLES, table)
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
};

export default ProjectVisibilityPlugin;
