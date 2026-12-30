import { EXPORTABLE } from "graphile-export/helpers";
import { checkPermission } from "lib/authz";
import {
  isOrganizationStatusTemplate,
  resolveDefaultStatusTemplateId,
} from "lib/feedback/defaultStatus";
import { moderateText, moderationRefusal } from "lib/moderation";
import { context, sideEffect } from "postgraphile/grafast";
import { wrapPlans } from "postgraphile/utils";

import { FEATURE_KEYS, billingBypassOrgIds, isWithinLimit } from "./constants";
import { isVisibleTo, memberOrganizationIds } from "./projectVisibility";

import type { InsertPost } from "lib/db/schema";
import type { PlanWrapperFn } from "postgraphile/utils";
import type { MutationScope } from "./types";

/**
 * Validate post permissions via PDP.
 *
 * - Create: Any authenticated user (with tier limits), on a private project
 *   only a member of its workspace; only admin+ may file a post into a status
 *   other than the project's default
 * - Update: Author or admin+ on organization; changing the status is admin+
 * - Delete: Author or admin+ on organization
 */
const validatePermissions = (propName: string, scope: MutationScope) =>
  EXPORTABLE(
    (
      context,
      sideEffect,
      checkPermission,
      billingBypassOrgIds,
      FEATURE_KEYS,
      isWithinLimit,
      moderateText,
      moderationRefusal,
      isOrganizationStatusTemplate,
      resolveDefaultStatusTemplateId,
      isVisibleTo,
      memberOrganizationIds,
      propName,
      scope,
    ): PlanWrapperFn =>
      (plan, _, fieldArgs) => {
        const $input = fieldArgs.getRaw(["input", propName]);
        // only updatePost has a patch; reading it on another input throws at
        // plan time, so other scopes pass a placeholder that is never read
        const $patch =
          scope === "update" ? fieldArgs.getRaw(["input", "patch"]) : $input;
        const $observer = context().get("observer");
        const $organizations = context().get("organizations");
        const $db = context().get("db");

        sideEffect(
          [$input, $patch, $observer, $organizations, $db],
          async ([input, patch, observer, organizations, db]) => {
            if (!observer) throw new Error("Unauthorized");

            const isAdmin = (organizationId: string) =>
              checkPermission(
                observer.identityProviderId,
                "organization",
                organizationId,
                "admin",
              );

            if (scope === "create") {
              const post = input as InsertPost;

              // A post is always authored by the caller; the input's userId was
              // previously trusted, so anyone could post as anyone
              if (post.userId !== observer.id) throw new Error("Unauthorized");

              // Screen the text before it reaches the board, like a comment
              const refusal = moderationRefusal(
                await moderateText(
                  [post.title, post.description].filter(Boolean).join("\n\n"),
                ),
              );
              if (refusal) throw refusal;

              const project = await db.query.projects.findFirst({
                where: (table, { eq }) => eq(table.id, post.projectId),
              });

              // A private project takes posts from its workspace only
              if (
                !project ||
                !isVisibleTo(
                  project,
                  memberOrganizationIds(observer, organizations),
                )
              )
                throw new Error("Project not found");

              // a post may only carry its own organization's status, and only
              // admins may file it anywhere but the project's default status
              if (post.statusTemplateId) {
                const isOwnStatus = await isOrganizationStatusTemplate(db, {
                  statusTemplateId: post.statusTemplateId,
                  organizationId: project.organizationId,
                });
                if (!isOwnStatus) throw new Error("Invalid status");

                const defaultStatusTemplateId =
                  await resolveDefaultStatusTemplateId(db, {
                    projectId: project.id,
                    organizationId: project.organizationId,
                  });

                if (
                  post.statusTemplateId !== defaultStatusTemplateId &&
                  !(await isAdmin(project.organizationId))
                )
                  throw new Error("Insufficient permissions");
              }

              // Get posts for this project to check unique users
              const posts = await db.query.posts.findMany({
                where: (table, { eq }) => eq(table.projectId, post.projectId),
                columns: { userId: true },
              });

              // Check unique feedback users limit
              const uniqueUsers = [...new Set(posts.map((p) => p.userId))];
              const currentUniqueCount = uniqueUsers.includes(observer.id)
                ? uniqueUsers.length
                : uniqueUsers.length + 1;

              const withinLimit = await isWithinLimit(
                { organizationId: project.organizationId },
                FEATURE_KEYS.MAX_FEEDBACK_USERS,
                currentUniqueCount - 1,
                billingBypassOrgIds,
              );

              if (!withinLimit && !uniqueUsers.includes(observer.id)) {
                throw new Error(
                  "Maximum number of unique users providing feedback has been reached",
                );
              }
            } else {
              const post = await db.query.posts.findFirst({
                where: (table, { eq }) => eq(table.id, input),
                with: {
                  project: true,
                },
              });

              if (!post) throw new Error("Post not found");

              const changesStatus =
                scope === "update" &&
                patch != null &&
                typeof patch === "object" &&
                "statusTemplateId" in patch;

              // Author can modify their own posts, but moving a post between
              // statuses is a moderation action reserved for admins
              if (observer.id !== post.userId || changesStatus) {
                // Check admin permission via PDP on organization
                const allowed = await isAdmin(post.project.organizationId);
                if (!allowed) throw new Error("Insufficient permissions");
              }

              const statusTemplateId = changesStatus
                ? (patch as { statusTemplateId?: string | null })
                    .statusTemplateId
                : null;

              if (
                statusTemplateId &&
                !(await isOrganizationStatusTemplate(db, {
                  statusTemplateId,
                  organizationId: post.project.organizationId,
                }))
              )
                throw new Error("Invalid status");

              // An edit is screened too, or it would be the way around the
              // check on a new post
              if (scope === "update") {
                const { title, description } = (patch ??
                  {}) as Partial<InsertPost>;
                const refusal = moderationRefusal(
                  await moderateText(
                    [title, description].filter(Boolean).join("\n\n"),
                  ),
                );
                if (refusal) throw refusal;
              }
            }
          },
        );

        return plan();
      },
    [
      context,
      sideEffect,
      checkPermission,
      billingBypassOrgIds,
      FEATURE_KEYS,
      isWithinLimit,
      moderateText,
      moderationRefusal,
      isOrganizationStatusTemplate,
      resolveDefaultStatusTemplateId,
      isVisibleTo,
      memberOrganizationIds,
      propName,
      scope,
    ],
  );

/**
 * Authorization plugin for posts.
 *
 * - Create: Any authenticated user (with tier limits), a member on a private
 *   project; non-default status is admin+
 * - Update: Author or admin+; status changes are admin+
 * - Delete: Author or admin+
 */
const PostPlugin = wrapPlans({
  Mutation: {
    createPost: validatePermissions("post", "create"),
    updatePost: validatePermissions("rowId", "update"),
    deletePost: validatePermissions("rowId", "delete"),
  },
});

export default PostPlugin;
