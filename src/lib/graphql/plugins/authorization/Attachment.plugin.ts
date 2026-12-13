import { EXPORTABLE } from "graphile-export/helpers";
import { checkPermission } from "lib/authz";
import { context, sideEffect } from "postgraphile/grafast";
import { wrapPlans } from "postgraphile/utils";

import { isVisibleTo, memberOrganizationIds } from "./projectVisibility";

import type { InsertAttachment } from "lib/db/schema";
import type { PlanWrapperFn } from "postgraphile/utils";
import type { MutationScope } from "./types";

/**
 * Validate attachment permissions via PDP.
 *
 * - Create: Post author or admin+ on the organization, uploading as
 *   themselves, with an object from their own upload prefix; on a private
 *   project only a member of its workspace
 * - Update: Uploader or admin+ on the organization
 * - Delete: Uploader or admin+ on the organization
 */
const validatePermissions = (propName: string, scope: MutationScope) =>
  EXPORTABLE(
    (
      context,
      sideEffect,
      checkPermission,
      isVisibleTo,
      memberOrganizationIds,
      propName,
      scope,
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

            if (scope === "create") {
              const { postId, userId, storageKey } = input as InsertAttachment;

              // An attachment is always uploaded by the caller
              if (userId !== observer.id) throw new Error("Unauthorized");

              // The object must come from the caller's own uploads (the upload
              // route stores them under `feedback/<subject>/`). Deleting an
              // attachment deletes its object, so a key from another user's
              // prefix would let the caller delete that user's file
              const [root, subject, name, ...rest] =
                String(storageKey).split("/");
              if (
                root !== "feedback" ||
                subject?.toLowerCase() !==
                  observer.identityProviderId.toLowerCase() ||
                !name ||
                rest.length > 0
              )
                throw new Error("Invalid attachment");

              const post = await db.query.posts.findFirst({
                where: (table, { eq }) => eq(table.id, postId),
                with: {
                  project: true,
                },
              });

              // A private project takes files from its workspace only
              if (
                !post ||
                !isVisibleTo(
                  post.project,
                  memberOrganizationIds(observer, organizations),
                )
              )
                throw new Error("Post does not exist");

              // Post author can attach to their own post
              if (post.userId !== observer.id) {
                const allowed = await checkPermission(
                  observer.identityProviderId,
                  "organization",
                  post.project.organizationId,
                  "admin",
                );
                if (!allowed) throw new Error("Unauthorized");
              }
            } else {
              const attachment = await db.query.attachments.findFirst({
                where: (table, { eq }) => eq(table.id, input),
                with: {
                  post: {
                    with: {
                      project: true,
                    },
                  },
                },
              });

              if (!attachment) throw new Error("Attachment not found");

              // Uploader can always modify their own attachments
              if (attachment.userId !== observer.id) {
                const allowed = await checkPermission(
                  observer.identityProviderId,
                  "organization",
                  attachment.post.project.organizationId,
                  "admin",
                );
                if (!allowed) throw new Error("Unauthorized");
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
      isVisibleTo,
      memberOrganizationIds,
      propName,
      scope,
    ],
  );

/**
 * Authorization plugin for attachments.
 *
 * - Create: Post author or admin+, as the uploader, with their own upload, a
 *   member on a private project
 * - Update: Uploader or admin+
 * - Delete: Uploader or admin+
 */
const AttachmentPlugin = wrapPlans({
  Mutation: {
    createAttachment: validatePermissions("attachment", "create"),
    updateAttachment: validatePermissions("rowId", "update"),
    deleteAttachment: validatePermissions("rowId", "delete"),
  },
});

export default AttachmentPlugin;
