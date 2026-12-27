/**
 * AuthZ Sync Plugin
 *
 * Syncs Backfeed resource mutations to the authorization store (PDP/OpenFGA).
 * Uses sideEffect to run sync logic after mutations complete.
 *
 * Uses Vortex for durable delivery when configured, falls back to direct Warden API.
 *
 * Note: Organization membership is managed by IDP (Gatekeeper), which syncs
 * member tuples directly to the AuthZ store. This plugin only handles
 * Backfeed-specific resources (projects).
 */

import { EXPORTABLE } from "graphile-export";
import { deleteTuples, isAuthzEnabled, writeTuples } from "lib/authz";
import { projectTuples, projectWorkspaceTuple } from "lib/authz/projectTuples";
import { context, sideEffect } from "postgraphile/grafast";
import { wrapPlans } from "postgraphile/utils";

import type { InsertProject } from "lib/db/schema";
import type { ObjectStep, Step } from "postgraphile/grafast";
import type { PlanWrapperFn } from "postgraphile/utils";

/**
 * Minimal shape of a pg row step: it can read an attribute as a step
 */
type RowStep = Step & { get: (attr: string) => Step };

/**
 * Sync project creation to authz store.
 * Links the project to its workspace, and the workspace to its organization.
 */
const syncCreateProject = (): PlanWrapperFn =>
  EXPORTABLE(
    (
      _context,
      sideEffect,
      isAuthzEnabled,
      writeTuples,
      projectTuples,
    ): PlanWrapperFn =>
      (plan, _, fieldArgs) => {
        const $result = plan();
        const $input = fieldArgs.getRaw(["input", "project"]);
        // The payload's `result` is the inserted row; its id is only known
        // once the insert has run
        const $projectId = ($result as ObjectStep<{ result: RowStep }>)
          .get("result")
          .get("id");

        sideEffect([$projectId, $input], async ([projectId, input]) => {
          if (!projectId) return;
          if (!isAuthzEnabled()) return;

          const { organizationId } = input as InsertProject;

          await writeTuples(projectTuples(projectId as string, organizationId));
        });

        return $result;
      },
    [context, sideEffect, isAuthzEnabled, writeTuples, projectTuples],
  );

/**
 * Sync project deletion to authz store.
 */
const syncDeleteProject = (): PlanWrapperFn =>
  EXPORTABLE(
    (
      context,
      sideEffect,
      isAuthzEnabled,
      deleteTuples,
      projectWorkspaceTuple,
    ): PlanWrapperFn =>
      (plan, _, fieldArgs) => {
        const $projectId = fieldArgs.getRaw(["input", "rowId"]);
        const $db = context().get("db");

        // Read the project's workspace before the delete: a side effect
        // planned ahead of the mutation runs ahead of it, while one that
        // depends on the result runs after the delete and finds no row
        const $organizationId = sideEffect(
          [$projectId, $db],
          async ([projectId, db]) => {
            if (!isAuthzEnabled()) return null;

            const project = await db.query.projects.findFirst({
              where: (table, { eq }) => eq(table.id, projectId as string),
              columns: { organizationId: true },
            });

            return project?.organizationId ?? null;
          },
        );

        const $result = plan();

        sideEffect(
          [$result, $projectId, $organizationId],
          async ([result, projectId, organizationId]) => {
            if (!result || !organizationId) return;

            // Remove only the project link: the workspace->organization link
            // is shared by the workspace's other projects
            await deleteTuples([
              projectWorkspaceTuple(
                projectId as string,
                organizationId as string,
              ),
            ]);
          },
        );

        return $result;
      },
    [context, sideEffect, isAuthzEnabled, deleteTuples, projectWorkspaceTuple],
  );

/**
 * AuthZ Sync Plugin
 *
 * Syncs resource mutations to the authorization store.
 * Errors are logged but don't fail mutations - eventual consistency.
 *
 * Note: Member tuples (user→organization relationships) are synced by IDP,
 * not by this plugin. This plugin only handles resource relationships.
 */
const AuthzSyncPlugin = wrapPlans({
  Mutation: {
    createProject: syncCreateProject(),
    deleteProject: syncDeleteProject(),
  },
});

export default AuthzSyncPlugin;
