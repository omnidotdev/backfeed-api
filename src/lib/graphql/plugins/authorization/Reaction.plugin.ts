import { EXPORTABLE } from "graphile-export/helpers";
import { context, sideEffect } from "postgraphile/grafast";
import { wrapPlans } from "postgraphile/utils";

import {
  isCommentVisible,
  isPostVisible,
  memberOrganizationIds,
} from "./projectVisibility";

import type { InsertReaction } from "lib/db/schema";
import type { PlanWrapperFn } from "postgraphile/utils";

/**
 * A reaction may only be created as the authenticated user, and on a private
 * project's post or comment only by a member of its workspace
 */
const validateCreate = (): PlanWrapperFn =>
  EXPORTABLE(
    (
      context,
      sideEffect,
      isCommentVisible,
      isPostVisible,
      memberOrganizationIds,
    ): PlanWrapperFn =>
      (plan, _, fieldArgs) => {
        const $input = fieldArgs.getRaw(["input", "reaction"]);
        const $observer = context().get("observer");
        const $organizations = context().get("organizations");
        const $db = context().get("db");

        sideEffect(
          [$input, $observer, $organizations, $db],
          async ([input, observer, organizations, db]) => {
            if (!observer) throw new Error("Unauthorized");

            const reaction = input as InsertReaction;
            if (observer.id !== reaction.userId) {
              throw new Error("Unauthorized");
            }

            const organizationIds = memberOrganizationIds(
              observer,
              organizations,
            );
            if (
              (reaction.postId &&
                !(await isPostVisible(db, reaction.postId, organizationIds))) ||
              (reaction.commentId &&
                !(await isCommentVisible(
                  db,
                  reaction.commentId,
                  organizationIds,
                )))
            )
              throw new Error("Not found");
          },
        );

        return plan();
      },
    [
      context,
      sideEffect,
      isCommentVisible,
      isPostVisible,
      memberOrganizationIds,
    ],
  );

/** Only the reaction's author may update or delete it. */
const validateOwner = (propName: string): PlanWrapperFn =>
  EXPORTABLE(
    (context, sideEffect, propName): PlanWrapperFn =>
      (plan, _, fieldArgs) => {
        const $input = fieldArgs.getRaw(["input", propName]);
        const $observer = context().get("observer");
        const $db = context().get("db");

        sideEffect([$input, $observer, $db], async ([input, observer, db]) => {
          if (!observer) throw new Error("Unauthorized");

          const reaction = await db.query.reactions.findFirst({
            where: (table, { eq }) => eq(table.id, input),
          });

          if (observer.id !== reaction?.userId) {
            throw new Error("Unauthorized");
          }
        });

        return plan();
      },
    [context, sideEffect, propName],
  );

/**
 * Authorization plugin for reactions.
 *
 * - Create: as the authenticated user only; a member on a private project
 * - Update/Delete: author only
 */
const ReactionPlugin = wrapPlans({
  Mutation: {
    createReaction: validateCreate(),
    updateReaction: validateOwner("rowId"),
    deleteReaction: validateOwner("rowId"),
  },
});

export default ReactionPlugin;
