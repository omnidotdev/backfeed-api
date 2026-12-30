import { PgAggregatesPreset } from "@graphile/pg-aggregates";
import { PgSimplifyInflectionPreset } from "@graphile/simplify-inflection";
import { pgSubscriber } from "lib/db/pubsub";
import { observerPlugin } from "lib/graphql/plugins";
import {
  AttachmentPlugin,
  CommentPlugin,
  PostPlugin,
  PrimaryKeyMutationsOnlyPlugin,
  ProjectLinkPlugin,
  ProjectPlugin,
  ProjectStatusConfigPlugin,
  ProjectVisibilityPlugin,
  ReactionPlugin,
  SmartTagPlugin,
  StatusTemplatePlugin,
  TagPlugin,
  UserEmailPlugin,
  UserPlugin,
  VotePlugin,
} from "lib/graphql/plugins/authorization";
import { AuthzSyncPlugin } from "lib/graphql/plugins/authz";
import { PgVectorPlugin } from "lib/graphql/plugins/codecs";
import { DefaultStatusTemplatesPlugin } from "lib/graphql/plugins/defaults";
import {
  EventEmissionPlugin,
  PostShippedPlugin,
  PostStatusHistoryPlugin,
} from "lib/graphql/plugins/events";
import {
  ChangePostStatusPlugin,
  DeletePostStatusChangePlugin,
  FeedbackIntakePlugin,
  NotificationPreferencePlugin,
  PostSignalProvenancePlugin,
  SignalIngestionPlugin,
  UpdatePostStatusChangePlugin,
} from "lib/graphql/plugins/feedback";
import { AttachmentCleanupPlugin } from "lib/graphql/plugins/media";
import {
  NotificationCenterPlugin,
  NotificationSubscriptionPlugin,
  NotificationWritePlugin,
} from "lib/graphql/plugins/notifications";
import { ReferenceExtractionPlugin } from "lib/graphql/plugins/references";
import {
  PostSearchPlugin,
  ProjectSearchPlugin,
} from "lib/graphql/plugins/search";
import { makePgService } from "postgraphile/adaptors/pg";
import { PostGraphileAmberPreset } from "postgraphile/presets/amber";
import { PostGraphileConnectionFilterPreset } from "postgraphile-plugin-connection-filter";

import { DATABASE_URL, isProdEnv } from "./env.config";

const preset: GraphileConfig.Preset = {
  extends: [
    PostGraphileAmberPreset,
    PostGraphileConnectionFilterPreset,
    PgSimplifyInflectionPreset,
    PgAggregatesPreset,
  ],
  schema: {
    retryOnInitFail: isProdEnv,
    sortExport: true,
    pgForbidSetofFunctionsToReturnNull: false,
    jsonScalarAsString: false,
    defaultBehavior: "-type:node -interface:node",
    // see https://github.com/graphile-contrib/postgraphile-plugin-connection-filter?tab=readme-ov-file#handling-null-and-empty-objects
    connectionFilterAllowNullInput: true,
    connectionFilterAllowEmptyObjectInput: true,
  },
  disablePlugins: ["PgIndexBehaviorsPlugin"],
  plugins: [
    // pgvector codec support (must load before introspection builds codecs)
    PgVectorPlugin,
    // Observer query plugin (returns current authenticated user)
    observerPlugin,
    // A private project and everything under it is readable by its workspace
    // only (adds the check to every select of a project-scoped table)
    ProjectVisibilityPlugin,
    // Authorization plugins (pre-mutation validation)
    PrimaryKeyMutationsOnlyPlugin,
    UserPlugin,
    // A user's email is theirs alone
    UserEmailPlugin,
    ProjectPlugin,
    ProjectLinkPlugin,
    ProjectStatusConfigPlugin,
    PostPlugin,
    StatusTemplatePlugin,
    VotePlugin,
    CommentPlugin,
    AttachmentPlugin,
    TagPlugin,
    ReactionPlugin,
    SmartTagPlugin,
    // AuthZ sync plugin (post-mutation sync to PDP)
    AuthzSyncPlugin,
    // Event emission plugin
    EventEmissionPlugin,
    // Reference extraction plugin (post_reference edges + post.mention events)
    ReferenceExtractionPlugin,
    // Media cleanup plugin (post-delete orphaned-object deletion)
    AttachmentCleanupPlugin,
    // Close-the-loop: emit backfeed.post.shipped when a post first ships
    PostShippedPlugin,
    // Record post status transitions into the status timeline
    PostStatusHistoryPlugin,
    // Default resource seeding plugins
    DefaultStatusTemplatesPlugin,
    // Signal provenance plugin (records a signal per created post)
    PostSignalProvenancePlugin,
    // Signal ingestion + promotion mutations (the senses -> board bridge)
    FeedbackIntakePlugin,
    SignalIngestionPlugin,
    // Status change with an optional note (note-carrying updatePost)
    ChangePostStatusPlugin,
    // Remove a single status-timeline entry (admin curation)
    DeletePostStatusChangePlugin,
    // Edit the note on a single status-timeline entry (admin curation)
    UpdatePostStatusChangePlugin,
    // Per-user email notification settings (observer-scoped)
    NotificationPreferencePlugin,
    // In-app notification center: write rows on comment/reaction/post (fan-out)
    NotificationWritePlugin,
    // In-app notification center: observer-scoped reads + mark-read mutations
    NotificationCenterPlugin,
    // In-app notification center: realtime push via Postgres LISTEN/NOTIFY
    NotificationSubscriptionPlugin,
    // Search indexing plugins
    ProjectSearchPlugin,
    PostSearchPlugin,
  ],
  grafserv: {
    graphiql: false,
  },
  pgServices: [
    makePgService({
      connectionString: DATABASE_URL,
      schemas: ["public"],
      // LISTEN/NOTIFY subscriber for GraphQL subscriptions. This app supplies
      // its own context function, so the subscriber is also injected onto the
      // context in createGraphqlContext (that is what the `listen` step reads).
      pgSubscriber,
    }),
  ],
};

export default preset;
