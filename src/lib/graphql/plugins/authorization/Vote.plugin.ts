import { EXPORTABLE } from "graphile-export/helpers";
import { context, sideEffect } from "postgraphile/grafast";
import { wrapPlans } from "postgraphile/utils";

import { isPostVisible, memberOrganizationIds } from "./projectVisibility";

import type { PlanWrapperFn } from "postgraphile/utils";

/**
 * Validate vote permissions.
 *
 * Votes are user-owned: only the author can update/delete their own vote.
 */
const validatePermissions = (propName: string) =>
  EXPORTABLE(
    (context, sideEffect, propName): PlanWrapperFn =>
      (plan, _, fieldArgs) => {
        const $input = fieldArgs.getRaw(["input", propName]);
        const $observer = context().get("observer");
        const $db = context().get("db");

        sideEffect([$input, $observer, $db], async ([input, observer, db]) => {
          if (!observer) throw new Error("Unauthorized");

          const vote = await db.query.votes.findFirst({
            where: (table, { eq }) => eq(table.id, input),
          });

          // Only allow the user who voted to update or delete their own vote
          if (observer.id !== vote?.userId) {
            throw new Error("Unauthorized");
          }
        });

        return plan();
      },
    [context, sideEffect, propName],
  );

/**
 * Validate a vote on create. The generated createVote took `userId` from the
 * input with no check, so any caller could cast votes as any user (an update
 * cannot change `userId`; see SmartTag.plugin). A vote on a private project's
 * post is its workspace's members only
 */
const validateAuthor = (propName: "vote") =>
  EXPORTABLE(
    (
      context,
      sideEffect,
      isPostVisible,
      memberOrganizationIds,
      propName,
    ): PlanWrapperFn =>
      (plan, _, fieldArgs) => {
        const $input = fieldArgs.getRaw(["input", propName]);
        const $observer = context().get("observer");
        const $organizations = context().get("organizations");
        const $db = context().get("db");

        sideEffect(
          [$input, $observer, $organizations, $db],
          async ([input, observer, organizations, db]) => {
            if (!observer) throw new Error("Unauthorized");

            const vote = input as { userId?: string; postId?: string } | null;
            if (vote?.userId !== observer.id) {
              throw new Error("Unauthorized");
            }

            const visible = await isPostVisible(
              db,
              String(vote.postId),
              memberOrganizationIds(observer, organizations),
            );
            if (!visible) throw new Error("Post not found");
          },
        );

        return plan();
      },
    [context, sideEffect, isPostVisible, memberOrganizationIds, propName],
  );

/**
 * Authorization plugin for votes.
 *
 * - Create: the caller, voting as themselves; a member on a private project
 * - Update: Author only
 * - Delete: Author only
 */
const VotePlugin = wrapPlans({
  Mutation: {
    createVote: validateAuthor("vote"),
    updateVote: validatePermissions("rowId"),
    deleteVote: validatePermissions("rowId"),
  },
});

export default VotePlugin;
