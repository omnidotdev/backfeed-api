import { deletedIdentitySmartTags } from "@omnidotdev/providers/deleted-identity";
import { jsonPgSmartTags } from "postgraphile/utils";

/**
 * A parent row may be readable by more people than the rows pointing at it:
 * users and statuses are readable by anyone while their posts may sit in a
 * private project, and a public project's or post's signals and clusters are
 * its workspace's own. A relation filter or a related-aggregate sort from the
 * parent side runs its own subquery, which the visibility check
 * (ProjectVisibility.plugin) does not reach, so `users(filter: { posts: {
 * some: ... } })` could test a private post's title. Drop those backward
 * filters and sorts; the forward ones (e.g. a post's status) stay
 */
const noFilterFromReadableParent = {
  tags: { backwardBehavior: "-filterBy -manyRelation:aggregates:orderBy" },
};

/**
 * Smart tag plugin, which controls Postgraphile API surface emission.
 * @see https://postgraphile.org/postgraphile/5/pg-smart-tags
 */
const SmartTagPlugin = jsonPgSmartTags({
  version: 1,
  config: {
    class: {
      // Deleted accounts are recorded only by the identity webhook and read
      // only when a user would be created; never part of the public API
      ...deletedIdentitySmartTags.class,
      user: {
        attribute: {
          // The account a user belongs to is set once, at sign-in: sign-in and
          // `user.deleted` both find the user by it
          identity_provider_id: { tags: { behavior: "-attribute:update" } },
          // An account's address is the person's own (see UserEmail.plugin):
          // no caller may look a user up, filter, or sort by it. It is also
          // unique and comes from the identity provider at sign-in, so an
          // update never sets it
          email: {
            tags: { behavior: "-filterBy -orderBy -attribute:update" },
          },
          // Unique, and set from the identity provider at sign-in like the email
          username: { tags: { behavior: "-attribute:update" } },
          // The key every row a user owns points at, and the row's own
          // timestamps, are the server's
          id: { tags: { behavior: "-attribute:update" } },
          created_at: { tags: { behavior: "-attribute:update" } },
          updated_at: { tags: { behavior: "-attribute:update" } },
        },
        constraint: {
          // Drops the generated `userByEmail` lookup, which answered anyone
          user_email_unique: { tags: { behavior: "-*" } },
        },
      },
      post: {
        constraint: {
          post_user_id_user_id_fk: noFilterFromReadableParent,
          post_status_template_id_status_template_id_fk:
            noFilterFromReadableParent,
          // A public post must not be filterable by its (workspace-only) cluster
          post_cluster_id_signal_cluster_id_fk: {
            tags: { forwardBehavior: "-filterBy" },
          },
        },
        attribute: {
          // Authorship is fixed at creation (the create path checks it is the
          // caller); an update must never re-attribute a post
          user_id: { tags: { behavior: "-attribute:update" } },
          // The project is checked at creation only; an update must never move
          // a post onto another workspace's board
          project_id: { tags: { behavior: "-attribute:update" } },
          // `number` is a per-project sequential identifier assigned by the
          // `assign_post_number` BEFORE INSERT trigger, so it must not be part
          // of the create/update input (the column is NOT NULL with no default,
          // which would otherwise make Postgraphile require it on `createPost`).
          number: {
            tags: { behavior: "-attribute:insert -attribute:update" },
          },
          // The duplicate and theme cluster are set by signal promotion, which
          // looks them up in the post's own project. A client value was never
          // checked, so it could point a post at another workspace's rows
          duplicate_of_id: {
            tags: { behavior: "-attribute:insert -attribute:update" },
          },
          cluster_id: {
            tags: { behavior: "-attribute:insert -attribute:update" },
          },
        },
      },
      signal: {
        constraint: {
          signal_user_id_user_id_fk: noFilterFromReadableParent,
          signal_project_id_project_id_fk: noFilterFromReadableParent,
          signal_post_id_post_id_fk: noFilterFromReadableParent,
        },
        // Signals are written only through the controlled `ingestSignal` /
        // `promoteSignalToPost` mutations (see SignalIngestion.plugin), which run
        // triage and enforce the no-auto-publish guardrail. The raw auto-CRUD
        // mutations are disabled so those cannot be bypassed; the read/query
        // surface is unaffected.
        tags: { behavior: "-insert -update -delete" },
      },
      post_status_change: {
        constraint: {
          post_status_change_changed_by_id_user_id_fk:
            noFilterFromReadableParent,
          post_status_change_to_status_template_id_status_template_id_fk:
            noFilterFromReadableParent,
        },
        // The status timeline is append-only and written server-side by the
        // PostStatusHistory plugin on `updatePost`. Disable the raw auto-CRUD
        // mutations so clients cannot forge or tamper with history; the
        // read/query surface (the timeline) is unaffected.
        tags: { behavior: "-insert -update -delete" },
      },
      // Authorship and the parent row are fixed at creation, where they are
      // checked; an update is authorized against the current parent only, so
      // it must never re-attribute a row or move it under another parent
      comment: {
        constraint: {
          comment_user_id_user_id_fk: noFilterFromReadableParent,
        },
        attribute: {
          user_id: { tags: { behavior: "-attribute:update" } },
          post_id: { tags: { behavior: "-attribute:update" } },
          parent_id: { tags: { behavior: "-attribute:update" } },
        },
      },
      vote: {
        constraint: {
          vote_user_id_user_id_fk: noFilterFromReadableParent,
        },
        attribute: {
          user_id: { tags: { behavior: "-attribute:update" } },
          post_id: { tags: { behavior: "-attribute:update" } },
        },
      },
      reaction: {
        constraint: {
          reaction_user_id_user_id_fk: noFilterFromReadableParent,
        },
        attribute: {
          user_id: { tags: { behavior: "-attribute:update" } },
          post_id: { tags: { behavior: "-attribute:update" } },
          comment_id: { tags: { behavior: "-attribute:update" } },
        },
      },
      attachment: {
        constraint: {
          attachment_user_id_user_id_fk: noFilterFromReadableParent,
        },
        attribute: {
          user_id: { tags: { behavior: "-attribute:update" } },
          post_id: { tags: { behavior: "-attribute:update" } },
          // Checked on create against the uploader's own prefix. Deleting an
          // attachment deletes this object, so it must never be repointed
          storage_key: { tags: { behavior: "-attribute:update" } },
        },
      },
      // A workspace's settings rows stay in that workspace and project: each
      // update checks the row's current workspace, so a new project or
      // workspace in the patch would skip the check for the destination
      project_link: {
        attribute: {
          project_id: { tags: { behavior: "-attribute:update" } },
        },
      },
      tag: {
        attribute: {
          project_id: { tags: { behavior: "-attribute:update" } },
        },
      },
      project_status_config: {
        constraint: {
          project_status_config_status_template_id_status_template_id_fk:
            noFilterFromReadableParent,
        },
        attribute: {
          project_id: { tags: { behavior: "-attribute:update" } },
          status_template_id: { tags: { behavior: "-attribute:update" } },
        },
      },
      status_template: {
        attribute: {
          organization_id: { tags: { behavior: "-attribute:update" } },
        },
      },
      warden_sync_queue: {
        // Durable retry queue for Warden tuple writes. The poller replays each
        // row's payload verbatim into writeTuples/deleteTuples, so the generated
        // createWardenSyncQueue (reachable without a token) let anyone forge
        // authorization tuples. Written and drained only by server code; hide
        // the table entirely
        tags: { behavior: "-*" },
      },
      post_reference: {
        // Mention/reference edges are derived from post bodies by the
        // ReferenceExtraction plugin; clients must not forge or delete them
        tags: { behavior: "-insert -update -delete" },
      },
      signal_cluster: {
        constraint: {
          signal_cluster_project_id_project_id_fk: noFilterFromReadableParent,
        },
        // Clusters are computed server-side from signal embeddings
        tags: { behavior: "-insert -update -delete" },
      },
      post_tag: {
        // Tag assignment goes through the guarded createPostTag/deletePostTag;
        // the unguarded update could repoint an assignment at any post
        tags: { behavior: "-update" },
      },
      notification_preference: {
        // Per-user settings, accessed only through the observer-scoped
        // `myNotificationPreference` query + `setNotificationPreference` mutation
        // (see NotificationPreference.plugin). Hide the raw table entirely so one
        // user can never read or write another's preferences.
        tags: { behavior: "-*" },
      },
      notification: {
        // Per-user notification records, accessed only through the observer-scoped
        // `myNotifications` / `unreadNotificationCount` queries + mark-read
        // mutations (see NotificationCenter.plugin). Hide the raw table entirely
        // so one user can never read or write another's notifications.
        tags: { behavior: "-*" },
      },
      project: {
        attribute: {
          // The inbound email key is server-generated (DB default) and unique;
          // expose it read-only so clients can show the address but cannot set or
          // collide on it. Regeneration is a future dedicated mutation.
          // Whoever holds it can email the project's signal inbox, so only the
          // workspace reads it (ProjectVisibility.plugin), and nobody may look
          // a project up, filter or sort by it
          inbound_email_key: {
            tags: {
              behavior:
                "-attribute:insert -attribute:update -filterBy -orderBy",
            },
          },
          // Same terms as the inbound email key; written only by
          // `rotateIntakeKey` / `removeIntakeKey` (FeedbackIntake.plugin)
          intake_key: {
            tags: {
              behavior:
                "-attribute:insert -attribute:update -filterBy -orderBy",
            },
          },
        },
        constraint: {
          // Drops the generated `projectByInboundEmailKey` lookup
          project_inbound_email_key_unique: { tags: { behavior: "-*" } },
          // Drops the generated `projectByIntakeKey` lookup
          project_intake_key_unique: { tags: { behavior: "-*" } },
        },
      },
    },
  },
});

export default SmartTagPlugin;
