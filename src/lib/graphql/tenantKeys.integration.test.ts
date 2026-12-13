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
  projectLinks,
  projectStatusConfigs,
  projects,
  reactions,
  statusTemplates,
  tags,
  users,
  votes,
} from "../db/schema";

import type { GraphQLSchema } from "graphql";
import type { dbPool } from "../db/db";

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * An update never moves a row to another workspace, project, post or owner.
 *
 * Every update checked permission against the row's CURRENT parent only,
 * while the patch accepted a new parent key, so an admin of one workspace
 * could move a project link onto another workspace's public board (and a post
 * author could move their post, comment or attachment there). This builds the
 * real preset against the test database and executes as a signed-in user
 */
describe.skipIf(!DATABASE_URL)(
  "tenant and parent keys (db integration)",
  () => {
    const runId = crypto.randomUUID();
    const organizationId = crypto.randomUUID();
    const victimOrganizationId = crypto.randomUUID();

    let pool: Pool;
    let db: typeof dbPool;
    let gqlSchema: GraphQLSchema;
    let resolvedPreset: unknown;
    let caller: typeof users.$inferSelect;
    let victim: typeof users.$inferSelect;

    // The caller's own board, and the victim's public board in another workspace
    let projectId: string;
    let victimProjectId: string;
    let victimPostId: string;
    let victimCommentId: string;
    let victimStatusTemplateId: string;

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

    /** Run `update<Type>` with a patch */
    const update = (type: string, rowId: string, patch: object) =>
      run(
        /* GraphQL */ `
        mutation ($rowId: UUID!, $patch: ${type}Patch!) {
          update${type}(input: { rowId: $rowId, patch: $patch }) {
            clientMutationId
          }
        }
      `,
        { rowId, patch },
      );

    /** Each case gets its own rows so one leak cannot mask another */
    const newPost = async () => {
      const [post] = await db
        .insert(posts)
        .values({ projectId, userId: caller.id, title: "Dark mode" })
        .returning();
      return post.id;
    };

    const newComment = async () => {
      const [comment] = await db
        .insert(comments)
        .values({ postId: await newPost(), userId: caller.id, message: "hi" })
        .returning();
      return comment.id;
    };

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
            email: `tenant-caller-${runId}@example.com`,
          },
          {
            identityProviderId: crypto.randomUUID(),
            name: "Victim",
            email: `tenant-victim-${runId}@example.com`,
          },
        ])
        .returning();

      const [project, victimProject] = await db
        .insert(projects)
        .values([
          // Numbered clear of the victim board, so a moved post cannot fail on
          // a clashing post number instead of on the move itself
          {
            organizationId,
            name: "Board",
            slug: `tenant-${runId}`,
            nextPostNumber: 1000,
          },
          {
            organizationId: victimOrganizationId,
            name: "Victim board",
            slug: `tenant-victim-${runId}`,
          },
        ])
        .returning();
      projectId = project.id;
      victimProjectId = victimProject.id;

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

      const [victimStatus] = await db
        .insert(statusTemplates)
        .values({
          organizationId: victimOrganizationId,
          name: "open",
          displayName: "Open",
        })
        .returning();
      victimStatusTemplateId = victimStatus.id;
    }, 60_000);

    afterAll(async () => {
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

    test("a project link cannot move to another workspace's project", async () => {
      const [link] = await db
        .insert(projectLinks)
        .values({ projectId, url: "https://example.com/phish" })
        .returning();

      const result = await update("ProjectLink", link.id, {
        projectId: victimProjectId,
      });

      expect(result.errors).toBeDefined();
      const [row] = await db
        .select({ projectId: projectLinks.projectId })
        .from(projectLinks)
        .where(eq(projectLinks.id, link.id));
      expect(row.projectId).toBe(projectId);
    });

    test("a tag cannot move to another workspace's project", async () => {
      const [tag] = await db
        .insert(tags)
        .values({ projectId, name: `bug-${crypto.randomUUID()}` })
        .returning();

      const result = await update("Tag", tag.id, {
        projectId: victimProjectId,
      });

      expect(result.errors).toBeDefined();
      const [row] = await db
        .select({ projectId: tags.projectId })
        .from(tags)
        .where(eq(tags.id, tag.id));
      expect(row.projectId).toBe(projectId);
    });

    test("a status config cannot move to another project or workspace status", async () => {
      const [status] = await db
        .insert(statusTemplates)
        .values({ organizationId, name: "open", displayName: "Open" })
        .returning();
      const [config] = await db
        .insert(projectStatusConfigs)
        .values({ projectId, statusTemplateId: status.id })
        .returning();

      const moved = await update("ProjectStatusConfig", config.id, {
        projectId: victimProjectId,
      });
      const repointed = await update("ProjectStatusConfig", config.id, {
        statusTemplateId: victimStatusTemplateId,
      });

      expect(moved.errors).toBeDefined();
      expect(repointed.errors).toBeDefined();
      const [row] = await db
        .select({
          projectId: projectStatusConfigs.projectId,
          statusTemplateId: projectStatusConfigs.statusTemplateId,
        })
        .from(projectStatusConfigs)
        .where(eq(projectStatusConfigs.id, config.id));
      expect(row).toEqual({ projectId, statusTemplateId: status.id });
    });

    test("a status template cannot move to another workspace", async () => {
      const [status] = await db
        .insert(statusTemplates)
        .values({ organizationId, name: "planned", displayName: "Planned" })
        .returning();

      const result = await update("StatusTemplate", status.id, {
        organizationId: victimOrganizationId,
      });

      expect(result.errors).toBeDefined();
      const [row] = await db
        .select({ organizationId: statusTemplates.organizationId })
        .from(statusTemplates)
        .where(eq(statusTemplates.id, status.id));
      expect(row.organizationId).toBe(organizationId);
    });

    test("a post cannot move to another workspace's project", async () => {
      const postId = await newPost();

      const result = await update("Post", postId, {
        projectId: victimProjectId,
      });

      expect(result.errors).toBeDefined();
      const [row] = await db
        .select({ projectId: posts.projectId })
        .from(posts)
        .where(eq(posts.id, postId));
      expect(row.projectId).toBe(projectId);
    });

    test("a comment cannot move to another post or thread", async () => {
      const commentId = await newComment();
      const [before] = await db
        .select({ postId: comments.postId })
        .from(comments)
        .where(eq(comments.id, commentId));

      const moved = await update("Comment", commentId, {
        postId: victimPostId,
      });
      const reparented = await update("Comment", commentId, {
        parentId: victimCommentId,
      });

      expect(moved.errors).toBeDefined();
      expect(reparented.errors).toBeDefined();
      const [row] = await db
        .select({ postId: comments.postId, parentId: comments.parentId })
        .from(comments)
        .where(eq(comments.id, commentId));
      expect(row).toEqual({ postId: before.postId, parentId: null });
    });

    test("an attachment cannot move to another post or uploader", async () => {
      const postId = await newPost();
      const [attachment] = await db
        .insert(attachments)
        .values({
          postId,
          userId: caller.id,
          url: "https://example.com/a.png",
          storageKey: `tenant/${crypto.randomUUID()}.png`,
          mimeType: "image/png",
          kind: "image",
        })
        .returning();

      const moved = await update("Attachment", attachment.id, {
        postId: victimPostId,
      });
      const reassigned = await update("Attachment", attachment.id, {
        userId: victim.id,
      });

      expect(moved.errors).toBeDefined();
      expect(reassigned.errors).toBeDefined();
      const [row] = await db
        .select({ postId: attachments.postId, userId: attachments.userId })
        .from(attachments)
        .where(eq(attachments.id, attachment.id));
      expect(row).toEqual({ postId, userId: caller.id });
    });

    test("a vote cannot move to another post", async () => {
      const postId = await newPost();
      const [vote] = await db
        .insert(votes)
        .values({ postId, userId: caller.id, voteType: "up" })
        .returning();

      const result = await update("Vote", vote.id, { postId: victimPostId });

      expect(result.errors).toBeDefined();
      const [row] = await db
        .select({ postId: votes.postId })
        .from(votes)
        .where(eq(votes.id, vote.id));
      expect(row.postId).toBe(postId);
    });

    test("a reaction cannot move to another post or comment", async () => {
      const postId = await newPost();
      const commentId = await newComment();
      const [onPost, onComment] = await db
        .insert(reactions)
        .values([
          { postId, userId: caller.id, emoji: "+1" },
          { commentId, userId: caller.id, emoji: "+1" },
        ])
        .returning();

      const movedPost = await update("Reaction", onPost.id, {
        postId: victimPostId,
      });
      const movedComment = await update("Reaction", onComment.id, {
        commentId: victimCommentId,
      });

      expect(movedPost.errors).toBeDefined();
      expect(movedComment.errors).toBeDefined();
      const rows = await db
        .select({
          id: reactions.id,
          postId: reactions.postId,
          commentId: reactions.commentId,
        })
        .from(reactions)
        .where(inArray(reactions.id, [onPost.id, onComment.id]));
      expect(rows).toContainEqual({ id: onPost.id, postId, commentId: null });
      expect(rows).toContainEqual({
        id: onComment.id,
        postId: null,
        commentId,
      });
    });

    test("ordinary updates are unaffected", async () => {
      const postId = await newPost();
      const commentId = await newComment();

      const renamed = await update("Post", postId, { title: "Light mode" });
      const edited = await update("Comment", commentId, { message: "edited" });

      expect(renamed.errors).toBeUndefined();
      expect(edited.errors).toBeUndefined();
      const [post] = await db
        .select({ title: posts.title })
        .from(posts)
        .where(eq(posts.id, postId));
      const [comment] = await db
        .select({ message: comments.message })
        .from(comments)
        .where(eq(comments.id, commentId));
      expect(post.title).toBe("Light mode");
      expect(comment.message).toBe("edited");
    });
  },
);
