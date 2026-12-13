import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { parse } from "graphql";
import { Pool } from "pg";
import { makeSchema } from "postgraphile";
import { execute, hookArgs } from "postgraphile/grafast";

import * as schema from "../db/schema";
import {
  attachments,
  comments,
  posts,
  projectStatusConfigs,
  projects,
  signalClusters,
  signals,
  statusTemplates,
  users,
} from "../db/schema";

import type { GraphQLSchema } from "graphql";
import type { dbPool } from "../db/db";

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * A create never makes a row for another user or points it at another
 * workspace's rows.
 *
 * Several creates checked the caller against the row's parent only, while the
 * input also named an owner or a second parent that nothing checked: an
 * attachment's uploader and storage object, a status config's status, a
 * reply's parent comment, a post's duplicate and cluster, a signal's project
 * and a status change's status. This builds the real preset against the test
 * database and executes as a signed-in user
 */
describe.skipIf(!DATABASE_URL)("owner and parent keys on create", () => {
  const runId = crypto.randomUUID();
  const organizationId = crypto.randomUUID();
  const victimOrganizationId = crypto.randomUUID();

  let pool: Pool;
  let db: typeof dbPool;
  let gqlSchema: GraphQLSchema;
  let resolvedPreset: unknown;
  let caller: typeof users.$inferSelect;
  let victim: typeof users.$inferSelect;

  // The caller's own board, and the victim's board in another workspace
  let projectId: string;
  let statusTemplateId: string;
  let victimProjectId: string;
  let victimPostId: string;
  let victimCommentId: string;
  let victimStatusTemplateId: string;
  let victimClusterId: string;

  const run = async (query: string, variables: Record<string, unknown>) => {
    const args = {
      schema: gqlSchema,
      document: parse(query),
      variableValues: variables,
      contextValue: { observer: caller, db },
    };
    await hookArgs(args as never, resolvedPreset as never, {} as never);
    return (await execute(args as never)) as {
      data?: Record<string, unknown> | null;
      errors?: unknown[];
    };
  };

  /** Run `create<Type>` with the row's fields */
  const create = (type: string, field: string, values: object) =>
    run(
      /* GraphQL */ `
        mutation ($values: ${type}Input!) {
          create${type}(input: { ${field}: $values }) { clientMutationId }
        }
      `,
      { values },
    );

  /** Each case gets its own post so one leak cannot mask another */
  const newPost = async () => {
    const [post] = await db
      .insert(posts)
      .values({ projectId, userId: caller.id, title: "Dark mode" })
      .returning();
    return post.id;
  };

  /** The fields the upload route returns, under the caller's own prefix */
  const upload = (storageKey: string) => ({
    url: "https://example.com/a.png",
    storageKey,
    mimeType: "image/png",
    kind: "image",
  });

  const ownKey = () =>
    `feedback/${caller.identityProviderId}/${crypto.randomUUID()}.png`;

  const attachmentsOf = (postId: string) =>
    db.select().from(attachments).where(eq(attachments.postId, postId));

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    db = drizzle({ client: pool, schema, casing: "snake_case" });

    const { default: preset } = await import("lib/config/graphile.config");
    const built = await makeSchema(preset);
    gqlSchema = built.schema;
    resolvedPreset = built.resolvedPreset;

    [caller, victim] = await db
      .insert(users)
      .values([
        {
          identityProviderId: crypto.randomUUID(),
          name: "Caller",
          email: `create-caller-${runId}@example.com`,
        },
        {
          identityProviderId: crypto.randomUUID(),
          name: "Victim",
          email: `create-victim-${runId}@example.com`,
        },
      ])
      .returning();

    const [project, victimProject] = await db
      .insert(projects)
      .values([
        { organizationId, name: "Board", slug: `create-${runId}` },
        {
          organizationId: victimOrganizationId,
          name: "Victim board",
          slug: `create-victim-${runId}`,
        },
      ])
      .returning();
    projectId = project.id;
    victimProjectId = victimProject.id;

    const [status, victimStatus] = await db
      .insert(statusTemplates)
      .values([
        { organizationId, name: "open", displayName: "Open" },
        {
          organizationId: victimOrganizationId,
          name: "open",
          displayName: "Open",
        },
      ])
      .returning();
    statusTemplateId = status.id;
    victimStatusTemplateId = victimStatus.id;

    const [victimPost] = await db
      .insert(posts)
      .values({ projectId: victimProjectId, userId: victim.id, title: "Hi" })
      .returning();
    victimPostId = victimPost.id;

    const [victimComment] = await db
      .insert(comments)
      .values({ postId: victimPostId, userId: victim.id, message: "hi" })
      .returning();
    victimCommentId = victimComment.id;

    const [victimCluster] = await db
      .insert(signalClusters)
      .values({ projectId: victimProjectId, label: "Theme" })
      .returning();
    victimClusterId = victimCluster.id;
  }, 60_000);

  afterAll(async () => {
    await db
      .delete(signals)
      .where(
        inArray(signals.organizationId, [organizationId, victimOrganizationId]),
      );
    await db
      .delete(projects)
      .where(inArray(projects.id, [projectId, victimProjectId]));
    await db
      .delete(statusTemplates)
      .where(
        inArray(statusTemplates.organizationId, [
          organizationId,
          victimOrganizationId,
        ]),
      );
    await db.delete(users).where(inArray(users.id, [caller.id, victim.id]));
    await pool.end();
  });

  describe("attachment", () => {
    test("an attachment cannot be created for another uploader", async () => {
      const postId = await newPost();

      const result = await create("Attachment", "attachment", {
        postId,
        userId: victim.id,
        ...upload(ownKey()),
      });

      expect(result.errors).toBeDefined();
      expect(await attachmentsOf(postId)).toEqual([]);
    });

    test("an attachment cannot claim another user's stored object", async () => {
      const postId = await newPost();

      // Deleting the attachment would then delete the victim's object
      const result = await create("Attachment", "attachment", {
        postId,
        userId: caller.id,
        ...upload(
          `feedback/${victim.identityProviderId}/${crypto.randomUUID()}.png`,
        ),
      });

      expect(result.errors).toBeDefined();
      expect(await attachmentsOf(postId)).toEqual([]);
    });

    test("an attachment's stored object cannot be repointed", async () => {
      const postId = await newPost();
      const [attachment] = await db
        .insert(attachments)
        .values({ postId, userId: caller.id, ...upload(ownKey()) })
        .returning();

      const result = await run(
        /* GraphQL */ `
          mutation ($rowId: UUID!, $patch: AttachmentPatch!) {
            updateAttachment(input: { rowId: $rowId, patch: $patch }) {
              clientMutationId
            }
          }
        `,
        {
          rowId: attachment.id,
          patch: {
            storageKey: `feedback/${victim.identityProviderId}/x.png`,
          },
        },
      );

      expect(result.errors).toBeDefined();
      const [row] = await attachmentsOf(postId);
      expect(row.storageKey).toBe(attachment.storageKey);
    });

    test("the caller can attach their own upload to their post", async () => {
      const postId = await newPost();

      const result = await create("Attachment", "attachment", {
        postId,
        userId: caller.id,
        ...upload(ownKey()),
      });

      expect(result.errors).toBeUndefined();
      expect(await attachmentsOf(postId)).toHaveLength(1);
    });
  });

  describe("project status config", () => {
    test("a status config cannot use another workspace's status", async () => {
      const result = await create(
        "ProjectStatusConfig",
        "projectStatusConfig",
        {
          projectId,
          statusTemplateId: victimStatusTemplateId,
        },
      );

      expect(result.errors).toBeDefined();
      const rows = await db
        .select()
        .from(projectStatusConfigs)
        .where(
          eq(projectStatusConfigs.statusTemplateId, victimStatusTemplateId),
        );
      expect(rows).toEqual([]);
    });

    test("a status config can use the workspace's own status", async () => {
      const result = await create(
        "ProjectStatusConfig",
        "projectStatusConfig",
        {
          projectId,
          statusTemplateId,
        },
      );

      expect(result.errors).toBeUndefined();
    });
  });

  describe("comment", () => {
    test("a reply cannot join a thread on another post", async () => {
      const postId = await newPost();

      const result = await create("Comment", "comment", {
        postId,
        userId: caller.id,
        parentId: victimCommentId,
        message: "Free prizes",
      });

      expect(result.errors).toBeDefined();
      const replies = await db
        .select()
        .from(comments)
        .where(eq(comments.parentId, victimCommentId));
      expect(replies).toEqual([]);
    });

    test("a reply can join a thread on the same post", async () => {
      const postId = await newPost();
      const [parent] = await db
        .insert(comments)
        .values({ postId, userId: caller.id, message: "hi" })
        .returning();

      const result = await create("Comment", "comment", {
        postId,
        userId: caller.id,
        parentId: parent.id,
        message: "Reply",
      });

      expect(result.errors).toBeUndefined();
    });
  });

  describe("post", () => {
    test("a post cannot be filed as a duplicate of another workspace's post", async () => {
      const result = await create("Post", "post", {
        projectId,
        userId: caller.id,
        title: "Dark mode",
        duplicateOfId: victimPostId,
      });

      expect(result.errors).toBeDefined();
      const rows = await db
        .select()
        .from(posts)
        .where(eq(posts.duplicateOfId, victimPostId));
      expect(rows).toEqual([]);
    });

    test("a post cannot join another workspace's cluster", async () => {
      const result = await create("Post", "post", {
        projectId,
        userId: caller.id,
        title: "Dark mode",
        clusterId: victimClusterId,
      });

      expect(result.errors).toBeDefined();
      const rows = await db
        .select()
        .from(posts)
        .where(eq(posts.clusterId, victimClusterId));
      expect(rows).toEqual([]);
    });

    test("an update cannot point a post at another workspace's post", async () => {
      const postId = await newPost();

      const result = await run(
        /* GraphQL */ `
          mutation ($rowId: UUID!, $patch: PostPatch!) {
            updatePost(input: { rowId: $rowId, patch: $patch }) {
              clientMutationId
            }
          }
        `,
        {
          rowId: postId,
          patch: { duplicateOfId: victimPostId, clusterId: victimClusterId },
        },
      );

      expect(result.errors).toBeDefined();
      const [row] = await db
        .select({
          duplicateOfId: posts.duplicateOfId,
          clusterId: posts.clusterId,
        })
        .from(posts)
        .where(eq(posts.id, postId));
      expect(row).toEqual({ duplicateOfId: null, clusterId: null });
    });
  });

  describe("signal", () => {
    const ingest = (target: string) =>
      run(
        /* GraphQL */ `
          mutation ($input: IngestSignalInput!) {
            ingestSignal(input: $input) { rowId }
          }
        `,
        {
          input: {
            organizationId,
            projectId: target,
            source: "email",
            rawContent: "Free prizes",
          },
        },
      );

    test("a signal cannot be routed to another workspace's project", async () => {
      const result = await ingest(victimProjectId);

      expect(result.errors).toBeDefined();
      const rows = await db
        .select()
        .from(signals)
        .where(eq(signals.projectId, victimProjectId));
      expect(rows).toEqual([]);
    });

    test("a signal can be routed to the workspace's own project", async () => {
      const result = await ingest(projectId);

      expect(result.errors).toBeUndefined();
    });
  });

  describe("status change", () => {
    const changeStatus = (postId: string, target: string) =>
      run(
        /* GraphQL */ `
          mutation ($input: ChangePostStatusInput!) {
            changePostStatus(input: $input) { id }
          }
        `,
        { input: { postId, statusTemplateId: target } },
      );

    test("a post cannot move to another workspace's status", async () => {
      const postId = await newPost();

      const result = await changeStatus(postId, victimStatusTemplateId);

      expect(result.errors).toBeDefined();
      const [row] = await db
        .select({ statusTemplateId: posts.statusTemplateId })
        .from(posts)
        .where(eq(posts.id, postId));
      expect(row.statusTemplateId).toBeNull();
    });

    test("a post can move to the workspace's own status", async () => {
      const postId = await newPost();

      const result = await changeStatus(postId, statusTemplateId);

      expect(result.errors).toBeUndefined();
    });
  });

  describe("user", () => {
    test("a caller cannot create a user record", async () => {
      // A record holding someone's email would block their first sign-in
      const email = `create-squat-${runId}@example.com`;

      const result = await create("User", "user", {
        identityProviderId: crypto.randomUUID(),
        name: "Squatter",
        email,
      });

      expect(result.errors).toBeDefined();
      const rows = await db.select().from(users).where(eq(users.email, email));
      expect(rows).toEqual([]);
    });
  });
});
