import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { parse, validate } from "graphql";
import { Pool } from "pg";
import { makeSchema } from "postgraphile";
import { execute, hookArgs } from "postgraphile/grafast";

import * as schema from "../db/schema";
import {
  attachments,
  comments,
  postTags,
  posts,
  projects,
  reactions,
  signalClusters,
  signals,
  statusTemplates,
  tags,
  users,
  votes,
} from "../db/schema";

import type { GraphQLSchema } from "graphql";
import type { dbPool } from "../db/db";

const DATABASE_URL = process.env.DATABASE_URL;

type Result = {
  data?: Record<string, unknown> | null;
  errors?: unknown[];
};

/** Who is asking: the observer and the workspaces their token claims */
type Viewer = {
  observer: typeof users.$inferSelect | null;
  organizations: Array<{ id: string }>;
};

/**
 * A workspace's own data stays in the workspace.
 *
 * Signals (raw feedback, including an inbound email's body and sender) and a
 * project's inbound email key were readable by anyone, even on a public board.
 * And a private project only hid its reads: anyone signed in could still post,
 * comment, vote, react and tag on it by id. This builds the real preset
 * against the test database and runs as an anonymous caller, a signed-in
 * caller from another workspace, and a member
 */
describe.skipIf(!DATABASE_URL)(
  "workspace-only data and writes (db integration)",
  () => {
    const runId = crypto.randomUUID();
    const organizationId = crypto.randomUUID();
    const otherOrganizationId = crypto.randomUUID();
    const senderAddress = `customer-${runId}@example.com`;

    let pool: Pool;
    let db: typeof dbPool;
    let gqlSchema: GraphQLSchema;
    let resolvedPreset: unknown;

    let member: typeof users.$inferSelect;
    let outsider: typeof users.$inferSelect;

    let anonymousViewer: Viewer;
    let outsiderViewer: Viewer;
    let memberViewer: Viewer;

    const ids: Record<string, string> = {};
    let inboundEmailKey: string;
    const intakeKey = `bfk_${runId}`;

    const run = async (
      viewer: Viewer,
      query: string,
      variables: Record<string, unknown> = {},
      executableSchema: GraphQLSchema = gqlSchema,
    ): Promise<Result> => {
      const document = parse(query);

      // Validate as the server does: a field the schema dropped is refused
      // there, while bare execution would skip it
      const validationErrors = validate(executableSchema, document);
      if (validationErrors.length) return { errors: [...validationErrors] };

      const args = {
        schema: executableSchema,
        document,
        variableValues: variables,
        contextValue: { ...viewer, db },
      };
      await hookArgs(args as never, resolvedPreset as never, {} as never);
      return (await execute(args as never)) as Result;
    };

    beforeAll(async () => {
      pool = new Pool({ connectionString: DATABASE_URL });
      db = drizzle({ client: pool, schema, casing: "snake_case" });

      const { default: preset } = await import("lib/config/graphile.config");
      const built = await makeSchema(preset);
      gqlSchema = built.schema;
      resolvedPreset = built.resolvedPreset;

      [member, outsider] = await db
        .insert(users)
        .values([
          {
            identityProviderId: crypto.randomUUID(),
            name: "Member",
            email: `member-${runId}@example.com`,
          },
          {
            identityProviderId: crypto.randomUUID(),
            name: "Outsider",
            email: `outsider-${runId}@example.com`,
          },
        ])
        .returning();

      anonymousViewer = { observer: null, organizations: [] };
      outsiderViewer = {
        observer: outsider,
        organizations: [{ id: otherOrganizationId }],
      };
      memberViewer = {
        observer: member,
        organizations: [{ id: organizationId }],
      };

      const [publicProject, privateProject] = await db
        .insert(projects)
        .values([
          {
            organizationId,
            name: "Public",
            slug: `public-${runId}`,
            intakeKey,
          },
          {
            organizationId,
            name: "Private",
            slug: `private-${runId}`,
            isPublic: false,
          },
        ])
        .returning();
      ids.publicProject = publicProject.id;
      ids.privateProject = privateProject.id;
      inboundEmailKey = publicProject.inboundEmailKey;

      await db
        .insert(statusTemplates)
        .values({ organizationId, name: "open", displayName: "Open" });

      const [publicPost, privatePost] = await db
        .insert(posts)
        .values([
          {
            projectId: publicProject.id,
            userId: member.id,
            title: "Dark mode",
          },
          {
            projectId: privateProject.id,
            userId: member.id,
            title: "Internal",
          },
        ])
        .returning();
      ids.publicPost = publicPost.id;
      ids.privatePost = privatePost.id;

      const [privateComment] = await db
        .insert(comments)
        .values({ postId: privatePost.id, userId: member.id, message: "Hi" })
        .returning();
      ids.privateComment = privateComment.id;

      const [privateTag, privateTagToRemove] = await db
        .insert(tags)
        .values([
          { projectId: privateProject.id, name: `tag-${runId}` },
          { projectId: privateProject.id, name: `tag-remove-${runId}` },
        ])
        .returning();
      ids.privateTag = privateTag.id;
      const [assignedTag] = await db
        .insert(postTags)
        .values({ postId: privatePost.id, tagId: privateTagToRemove.id })
        .returning();
      ids.privatePostTag = assignedTag.id;

      const [cluster] = await db
        .insert(signalClusters)
        .values({ projectId: publicProject.id, label: "Billing complaints" })
        .returning();
      ids.cluster = cluster.id;
      await db
        .update(posts)
        .set({ clusterId: cluster.id })
        .where(eq(posts.id, publicPost.id));

      // An email that reached the public board's inbox, and an untriaged one
      const [emailSignal, untriagedSignal] = await db
        .insert(signals)
        .values([
          {
            organizationId,
            projectId: publicProject.id,
            postId: publicPost.id,
            clusterId: cluster.id,
            source: "email",
            rawContent: `Refund my order ${runId}`,
            sourceMetadata: { from: senderAddress },
          },
          {
            organizationId,
            source: "email",
            rawContent: `Untriaged ${runId}`,
            sourceMetadata: { from: senderAddress },
          },
        ])
        .returning();
      ids.emailSignal = emailSignal.id;
      ids.untriagedSignal = untriagedSignal.id;
    }, 60_000);

    afterAll(async () => {
      await db
        .delete(signals)
        .where(inArray(signals.organizationId, [organizationId]));
      await db
        .delete(projects)
        .where(inArray(projects.id, [ids.publicProject, ids.privateProject]));
      await db
        .delete(statusTemplates)
        .where(eq(statusTemplates.organizationId, organizationId));
      await db.delete(users).where(inArray(users.id, [member.id, outsider.id]));
      await pool.end();
    });

    /** Reads of a public board's workspace-only data, and how much came back */
    const READS: Record<
      string,
      {
        query: string;
        variables: () => Record<string, unknown>;
        found: (data: Record<string, unknown>) => number;
      }
    > = {
      signals: {
        query: /* GraphQL */ `
          query ($organizationId: String!) {
            signals(condition: { organizationId: $organizationId }) {
              totalCount
              nodes { rawContent sourceMetadata }
            }
          }
        `,
        variables: () => ({ organizationId }),
        found: (data) => (data.signals as { totalCount: number }).totalCount,
      },
      signal: {
        query: /* GraphQL */ `
          query ($id: UUID!) {
            signal(rowId: $id) { rawContent }
          }
        `,
        variables: () => ({ id: ids.untriagedSignal }),
        found: (data) => (data.signal ? 1 : 0),
      },
      projectSignals: {
        query: /* GraphQL */ `
          query ($id: UUID!) {
            project(rowId: $id) {
              signals { totalCount }
              signalClusters { totalCount }
            }
          }
        `,
        variables: () => ({ id: ids.publicProject }),
        found: (data) => {
          const project = data.project as Record<
            string,
            { totalCount: number }
          >;
          return project.signals.totalCount + project.signalClusters.totalCount;
        },
      },
      postSignals: {
        query: /* GraphQL */ `
          query ($id: UUID!) {
            post(rowId: $id) {
              signals { totalCount }
              cluster { label }
            }
          }
        `,
        variables: () => ({ id: ids.publicPost }),
        found: (data) => {
          const post = data.post as {
            signals: { totalCount: number };
            cluster: unknown;
          };
          return post.signals.totalCount + (post.cluster ? 1 : 0);
        },
      },
      signalCluster: {
        query: /* GraphQL */ `
          query ($id: UUID!) {
            signalCluster(rowId: $id) { label }
          }
        `,
        variables: () => ({ id: ids.cluster }),
        found: (data) => (data.signalCluster ? 1 : 0),
      },
      inboundEmailKey: {
        query: /* GraphQL */ `
          query ($id: UUID!) {
            project(rowId: $id) { inboundEmailKey }
          }
        `,
        variables: () => ({ id: ids.publicProject }),
        found: (data) =>
          (data.project as { inboundEmailKey: string | null })
            .inboundEmailKey === inboundEmailKey
            ? 1
            : 0,
      },
      intakeKey: {
        query: /* GraphQL */ `
          query ($id: UUID!) {
            project(rowId: $id) { intakeKey }
          }
        `,
        variables: () => ({ id: ids.publicProject }),
        found: (data) =>
          (data.project as { intakeKey: string | null }).intakeKey === intakeKey
            ? 1
            : 0,
      },
    };

    /** Lookups by data only the workspace holds; refused outright */
    const PROBES: Record<string, () => [string, Record<string, unknown>]> = {
      projectByInboundEmailKey: () => [
        /* GraphQL */ `
          query ($key: String!) {
            projectByInboundEmailKey(inboundEmailKey: $key) { rowId }
          }
        `,
        { key: inboundEmailKey },
      ],
      projectByIntakeKey: () => [
        /* GraphQL */ `
          query ($key: String!) {
            projectByIntakeKey(intakeKey: $key) { rowId }
          }
        `,
        { key: intakeKey },
      ],
      "projects filtered by intake key": () => [
        /* GraphQL */ `
          query ($key: String!) {
            projects(filter: { intakeKey: { equalTo: $key } }) {
              totalCount
            }
          }
        `,
        { key: intakeKey },
      ],
      "projects filtered by inbound email key": () => [
        /* GraphQL */ `
          query ($key: String!) {
            projects(filter: { inboundEmailKey: { equalTo: $key } }) {
              totalCount
            }
          }
        `,
        { key: inboundEmailKey },
      ],
      "projects filtered by a signal's content": () => [
        /* GraphQL */ `
          query ($content: String!) {
            projects(
              filter: { signals: { some: { rawContent: { includes: $content } } } }
            ) {
              totalCount
            }
          }
        `,
        { content: "Refund" },
      ],
      "posts filtered by their signals": () => [
        /* GraphQL */ `
          query ($content: String!) {
            posts(
              filter: { signals: { some: { rawContent: { includes: $content } } } }
            ) {
              totalCount
            }
          }
        `,
        { content: "Refund" },
      ],
      "posts filtered by their cluster's label": () => [
        /* GraphQL */ `
          query ($label: String!) {
            posts(filter: { cluster: { label: { equalTo: $label } } }) {
              totalCount
            }
          }
        `,
        { label: "Billing complaints" },
      ],
    };

    describe.each([
      ["an anonymous caller", () => anonymousViewer],
      ["a signed-in caller from another workspace", () => outsiderViewer],
    ])("for %s", (_, viewer) => {
      test.each(Object.keys(READS))(
        "%s on a public board is hidden",
        async (name) => {
          const read = READS[name];
          const result = await run(viewer(), read.query, read.variables());

          expect(result.errors).toBeUndefined();
          expect(read.found(result.data ?? {})).toBe(0);
        },
      );
    });

    test.each(Object.keys(READS))(
      "%s is readable by a member of the workspace",
      async (name) => {
        const read = READS[name];
        const result = await run(memberViewer, read.query, read.variables());

        expect(result.errors).toBeUndefined();
        expect(read.found(result.data ?? {})).toBeGreaterThan(0);
      },
    );

    test.each(Object.keys(PROBES))("%s is refused", async (name) => {
      const [query, variables] = PROBES[name]();
      const result = await run(anonymousViewer, query, variables);

      expect(result.errors).toBeDefined();
    });

    /** A write on a board: the mutation, its variables, and what it wrote */
    type Write = {
      query: string;
      variables: (viewer: Viewer, projectId: string) => Record<string, unknown>;
      written: (viewer: Viewer, projectId: string) => Promise<number>;
    };

    const postOf = (projectId: string) =>
      projectId === ids.privateProject ? ids.privatePost : ids.publicPost;

    const WRITES: Record<string, Write> = {
      createPost: {
        query: /* GraphQL */ `
          mutation ($input: CreatePostInput!) {
            createPost(input: $input) { clientMutationId }
          }
        `,
        variables: (viewer, projectId) => ({
          input: {
            post: {
              projectId,
              userId: viewer.observer?.id,
              title: `Written by ${viewer.observer?.name}`,
            },
          },
        }),
        written: async (viewer, projectId) =>
          (
            await db.select().from(posts).where(eq(posts.projectId, projectId))
          ).filter(
            (row) =>
              row.userId === viewer.observer?.id &&
              row.title?.startsWith("Written by"),
          ).length,
      },
      createComment: {
        query: /* GraphQL */ `
          mutation ($input: CreateCommentInput!) {
            createComment(input: $input) { clientMutationId }
          }
        `,
        variables: (viewer, projectId) => ({
          input: {
            comment: {
              postId: postOf(projectId),
              userId: viewer.observer?.id,
              message: "A comment",
            },
          },
        }),
        written: async (viewer, projectId) =>
          (
            await db
              .select()
              .from(comments)
              .where(eq(comments.postId, postOf(projectId)))
          ).filter((row) => row.userId === viewer.observer?.id).length,
      },
      createVote: {
        query: /* GraphQL */ `
          mutation ($input: CreateVoteInput!) {
            createVote(input: $input) { clientMutationId }
          }
        `,
        variables: (viewer, projectId) => ({
          input: {
            vote: {
              postId: postOf(projectId),
              userId: viewer.observer?.id,
              voteType: "up",
            },
          },
        }),
        written: async (viewer, projectId) =>
          (
            await db
              .select()
              .from(votes)
              .where(eq(votes.postId, postOf(projectId)))
          ).filter((row) => row.userId === viewer.observer?.id).length,
      },
      createReaction: {
        query: /* GraphQL */ `
          mutation ($input: CreateReactionInput!) {
            createReaction(input: $input) { clientMutationId }
          }
        `,
        variables: (viewer, projectId) => ({
          input: {
            reaction: {
              postId: postOf(projectId),
              userId: viewer.observer?.id,
              emoji: "🎉",
            },
          },
        }),
        written: async (viewer, projectId) =>
          (
            await db
              .select()
              .from(reactions)
              .where(eq(reactions.postId, postOf(projectId)))
          ).filter((row) => row.userId === viewer.observer?.id).length,
      },
    };

    test.each(Object.keys(WRITES))(
      "%s on a private board is refused for another workspace",
      async (name) => {
        const write = WRITES[name];
        const result = await run(
          outsiderViewer,
          write.query,
          write.variables(outsiderViewer, ids.privateProject),
        );

        expect(result.errors).toBeDefined();
        expect(await write.written(outsiderViewer, ids.privateProject)).toBe(0);
      },
    );

    test.each(Object.keys(WRITES))(
      "%s on a private board is allowed for a member",
      async (name) => {
        const write = WRITES[name];
        const result = await run(
          memberViewer,
          write.query,
          write.variables(memberViewer, ids.privateProject),
        );

        expect(result.errors).toBeUndefined();
        expect(
          await write.written(memberViewer, ids.privateProject),
        ).toBeGreaterThan(0);
      },
    );

    test.each(Object.keys(WRITES))(
      "%s on a public board stays open to any signed-in caller",
      async (name) => {
        const write = WRITES[name];
        const result = await run(
          outsiderViewer,
          write.query,
          write.variables(outsiderViewer, ids.publicProject),
        );

        expect(result.errors).toBeUndefined();
        expect(
          await write.written(outsiderViewer, ids.publicProject),
        ).toBeGreaterThan(0);
      },
    );

    test("reacting to a private board's comment is refused for another workspace", async () => {
      const result = await run(
        outsiderViewer,
        /* GraphQL */ `
          mutation ($input: CreateReactionInput!) {
            createReaction(input: $input) { clientMutationId }
          }
        `,
        {
          input: {
            reaction: {
              commentId: ids.privateComment,
              userId: outsider.id,
              emoji: "👍",
            },
          },
        },
      );

      expect(result.errors).toBeDefined();
      const rows = await db
        .select()
        .from(reactions)
        .where(eq(reactions.commentId, ids.privateComment));
      expect(rows).toEqual([]);
    });

    test("tagging a private board's post is refused for another workspace", async () => {
      const result = await run(
        outsiderViewer,
        /* GraphQL */ `
          mutation ($input: CreatePostTagInput!) {
            createPostTag(input: $input) { clientMutationId }
          }
        `,
        {
          input: {
            postTag: { postId: ids.privatePost, tagId: ids.privateTag },
          },
        },
      );

      expect(result.errors).toBeDefined();
      const rows = await db
        .select()
        .from(postTags)
        .where(eq(postTags.tagId, ids.privateTag));
      expect(rows).toEqual([]);
    });

    test("untagging a private board's post is refused for another workspace", async () => {
      const result = await run(
        outsiderViewer,
        /* GraphQL */ `
          mutation ($rowId: UUID!) {
            deletePostTag(input: { rowId: $rowId }) { clientMutationId }
          }
        `,
        { rowId: ids.privatePostTag },
      );

      expect(result.errors).toBeDefined();
      const rows = await db
        .select()
        .from(postTags)
        .where(eq(postTags.id, ids.privatePostTag));
      expect(rows).toHaveLength(1);
    });

    test("the exported schema the server runs applies the same checks", async () => {
      // The server runs the schema exported by `bun graphql:generate`, where
      // the checks are serialized code rather than the plugins themselves
      const { schema: exported } = await import(
        "generated/graphql/schema.executable"
      );
      const read = async (viewer: Viewer, name: string) => {
        const { query, variables, found } = READS[name];
        const result = await run(viewer, query, variables(), exported);
        expect(result.errors).toBeUndefined();
        return found(result.data ?? {});
      };

      for (const name of ["signals", "inboundEmailKey", "intakeKey"]) {
        expect(await read(anonymousViewer, name)).toBe(0);
        expect(await read(outsiderViewer, name)).toBe(0);
        expect(await read(memberViewer, name)).toBeGreaterThan(0);
      }

      const comment = await run(
        outsiderViewer,
        WRITES.createComment.query,
        WRITES.createComment.variables(outsiderViewer, ids.privateProject),
        exported,
      );
      expect(comment.errors).toBeDefined();
      expect(
        await WRITES.createComment.written(outsiderViewer, ids.privateProject),
      ).toBe(0);
    }, 60_000);

    test("attaching a file to a private board's post is refused for another workspace", async () => {
      const result = await run(
        outsiderViewer,
        /* GraphQL */ `
          mutation ($input: CreateAttachmentInput!) {
            createAttachment(input: $input) { clientMutationId }
          }
        `,
        {
          input: {
            attachment: {
              postId: ids.privatePost,
              userId: outsider.id,
              url: "https://example.com/a.png",
              storageKey: `feedback/${outsider.identityProviderId}/${runId}.png`,
              mimeType: "image/png",
              kind: "image",
            },
          },
        },
      );

      expect(result.errors).toBeDefined();
      const rows = await db
        .select()
        .from(attachments)
        .where(eq(attachments.postId, ids.privatePost));
      expect(rows).toEqual([]);
    });
  },
);
