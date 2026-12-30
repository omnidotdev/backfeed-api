/**
 * Signal Ingestion Plugin
 *
 * Adds the two controlled write paths for signals:
 *
 * - `ingestSignal`: capture external input as a triaged, pending signal. Nothing
 *   ingested auto-publishes to a public board; it lands `pending` and needs an
 *   explicit promotion.
 * - `promoteSignalToPost`: turn a routed pending signal into a public board post
 *   and link the signal to it, then index the post and emit `backfeed.post.created`.
 *
 * Both require admin on the organization: ingestion is an operator action and
 * promotion is moderation. The raw auto-CRUD signal mutations are disabled (see
 * SmartTag.plugin) so triage and the no-auto-publish guardrail cannot be bypassed.
 *
 * The mutation orchestration (authz + side effects) lives here; the database
 * write logic is the unit-tested core in `lib/feedback/promote`.
 */

import { eq } from "drizzle-orm";
import { EXPORTABLE } from "graphile-export";
import { GraphQLError } from "graphql";
import { checkPermission } from "lib/authz";
import { signals } from "lib/db/schema";
import { findSimilarPosts } from "lib/feedback/dedupe";
import { embeddingProvider } from "lib/feedback/embedding";
import {
  ingestSignal as ingestSignalRecord,
  promoteSignalToPost as promoteSignalRecord,
} from "lib/feedback/promote";
import {
  isProjectVisible,
  memberOrganizationIds,
} from "lib/graphql/plugins/authorization/projectVisibility";
import { moderateText, moderationRefusal } from "lib/moderation";
import { events } from "lib/providers";
import { indexPost, isSearchEnabled } from "lib/search";
import { context, lambda } from "postgraphile/grafast";
import { gql, makeExtendSchemaPlugin } from "postgraphile/utils";

const SignalIngestionPlugin = makeExtendSchemaPlugin(() => ({
  typeDefs: gql`
    input IngestSignalInput {
      organizationId: UUID!
      source: String!
      rawContent: String!
      projectId: UUID
      sourceMetadata: JSON
    }

    type IngestSignalPayload {
      id: UUID!
      source: String!
      type: String
      status: String!
      sentiment: String
      projectId: UUID
    }

    input PromoteSignalToPostInput {
      signalId: UUID!
      title: String
      """
      Text for the post. Defaults to what the person wrote.
      """
      description: String
    }

    type PromoteSignalToPostPayload {
      id: UUID!
      title: String
      description: String
      source: String
      projectId: UUID!
      """
      Whether the feedback joined an existing post instead of creating one.
      """
      merged: Boolean!
    }

    type SimilarPostStatus {
      displayName: String!
      color: String
    }

    type SimilarPost {
      id: UUID!
      number: Int
      title: String
      score: Float!
      status: SimilarPostStatus
    }

    extend type Mutation {
      ingestSignal(input: IngestSignalInput!): IngestSignalPayload
      promoteSignalToPost(
        input: PromoteSignalToPostInput!
      ): PromoteSignalToPostPayload
    }

    extend type Query {
      """
      Posts similar to a draft, to surface possible duplicates at submit time.
      """
      similarPosts(projectId: UUID!, content: String!): [SimilarPost!]!
    }
  `,
  plans: {
    Query: {
      similarPosts: EXPORTABLE(
        (
          context,
          findSimilarPosts,
          isProjectVisible,
          lambda,
          memberOrganizationIds,
        ) =>
          // biome-ignore lint/suspicious/noExplicitAny: Grafast plan signature
          function plan(_$root: any, fieldArgs: any) {
            const $projectId = fieldArgs.getRaw("projectId");
            const $content = fieldArgs.getRaw("content");
            const $db = context().get("db");
            const $observer = context().get("observer");
            const $organizations = context().get("organizations");

            return lambda(
              [$projectId, $content, $db, $observer, $organizations],
              // biome-ignore lint/suspicious/noExplicitAny: Grafast lambda values
              async (values: any) => {
                const [projectId, content, db, observer, organizations] =
                  values;

                // A private project's posts are its workspace's alone
                const visible = await isProjectVisible(
                  db,
                  projectId,
                  memberOrganizationIds(observer, organizations),
                );
                if (!visible) return [];

                return findSimilarPosts(db, projectId, content);
              },
              false,
            );
          },
        [
          context,
          findSimilarPosts,
          isProjectVisible,
          lambda,
          memberOrganizationIds,
        ],
      ),
    },
    Mutation: {
      ingestSignal: EXPORTABLE(
        (
          GraphQLError,
          checkPermission,
          context,
          embeddingProvider,
          ingestSignalRecord,
          lambda,
        ) =>
          // biome-ignore lint/suspicious/noExplicitAny: Grafast plan signature
          function plan(_$root: any, fieldArgs: any) {
            const $input = fieldArgs.getRaw("input");
            const $observer = context().get("observer");
            const $db = context().get("db");

            return lambda(
              [$input, $observer, $db],
              // biome-ignore lint/suspicious/noExplicitAny: Grafast lambda values
              async (values: any) => {
                const [input, observer, db] = values;

                if (!observer) throw new GraphQLError("Unauthorized");

                const allowed = await checkPermission(
                  observer.identityProviderId,
                  "organization",
                  input.organizationId,
                  "admin",
                );
                if (!allowed) {
                  throw new GraphQLError("Insufficient permissions");
                }

                // A signal may only be routed to one of its own workspace's
                // projects: promoting it would publish a post on that board
                if (input.projectId) {
                  const project = await db.query.projects.findFirst({
                    // biome-ignore lint/suspicious/noExplicitAny: drizzle where callback
                    where: (table: any, { and, eq }: any) =>
                      and(
                        eq(table.id, input.projectId),
                        eq(table.organizationId, input.organizationId),
                      ),
                    columns: { id: true },
                  });
                  if (!project) throw new GraphQLError("Project not found");
                }

                // Embed through the gateway, billed to the workspace (null ->
                // lexical fallback)
                const embedding = await embeddingProvider.embed(
                  input.rawContent,
                  {
                    organizationId: input.organizationId,
                    actorId: observer.identityProviderId,
                  },
                );
                return ingestSignalRecord(db, { ...input, embedding });
              },
              false,
            );
          },
        [
          GraphQLError,
          checkPermission,
          context,
          embeddingProvider,
          ingestSignalRecord,
          lambda,
        ],
      ),

      promoteSignalToPost: EXPORTABLE(
        (
          GraphQLError,
          checkPermission,
          context,
          eq,
          events,
          indexPost,
          isSearchEnabled,
          lambda,
          moderateText,
          moderationRefusal,
          promoteSignalRecord,
          signals,
        ) =>
          // biome-ignore lint/suspicious/noExplicitAny: Grafast plan signature
          function plan(_$root: any, fieldArgs: any) {
            const $input = fieldArgs.getRaw("input");
            const $observer = context().get("observer");
            const $db = context().get("db");

            return lambda(
              [$input, $observer, $db],
              // biome-ignore lint/suspicious/noExplicitAny: Grafast lambda values
              async (values: any) => {
                const [input, observer, db] = values;

                if (!observer) throw new GraphQLError("Unauthorized");

                const [signal] = await db
                  .select({
                    organizationId: signals.organizationId,
                    rawContent: signals.rawContent,
                  })
                  .from(signals)
                  .where(eq(signals.id, input.signalId));

                if (!signal) throw new GraphQLError("Signal not found");

                const allowed = await checkPermission(
                  observer.identityProviderId,
                  "organization",
                  signal.organizationId,
                  "admin",
                );
                if (!allowed) {
                  throw new GraphQLError("Insufficient permissions");
                }

                // Screen what the board will show, which is the original text
                // wherever the admin did not replace it
                const refusal = moderationRefusal(
                  await moderateText(
                    [input.title, input.description ?? signal.rawContent]
                      .filter(Boolean)
                      .join("\n\n"),
                  ),
                );
                if (refusal) throw refusal;

                const { post, merged } = await promoteSignalRecord(db, {
                  signalId: input.signalId,
                  userId: observer.id,
                  title: input.title,
                  description: input.description,
                });

                // On merge the canonical post already exists (and was indexed +
                // emitted when first created), so only fire side effects for a
                // newly created post. Best-effort, never fatal.
                if (!merged) {
                  if (isSearchEnabled) {
                    try {
                      await indexPost(post, signal.organizationId);
                    } catch (error) {
                      console.error(
                        "[Signal Promote] Failed to index post:",
                        error,
                      );
                    }
                  }
                  try {
                    await events.emit({
                      type: "backfeed.post.created",
                      data: {
                        postId: post.id,
                        projectId: post.projectId,
                        organizationId: signal.organizationId,
                      },
                      organizationId: signal.organizationId,
                      subject: post.id,
                    });
                  } catch (error) {
                    console.error(
                      "[Signal Promote] Failed to emit post.created:",
                      error,
                    );
                  }
                }

                return { ...post, merged };
              },
              false,
            );
          },
        [
          GraphQLError,
          checkPermission,
          context,
          eq,
          events,
          indexPost,
          isSearchEnabled,
          lambda,
          moderateText,
          moderationRefusal,
          promoteSignalRecord,
          signals,
        ],
      ),
    },
  },
}));

export default SignalIngestionPlugin;
