import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { parse, validate } from "graphql";
import { Pool } from "pg";
import { makeSchema } from "postgraphile";
import { execute, hookArgs } from "postgraphile/grafast";

import * as schema from "../db/schema";
import {
  attachments,
  comments,
  postReferences,
  postStatusChanges,
  postTags,
  posts,
  projectLinks,
  projectStatusConfigs,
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
 * A private project is readable by its workspace only.
 *
 * `isPublic` was stored and shown in the app, but no read path checked it, so a
 * private project and everything under it (posts, comments, votes, reactions,
 * tags, links, statuses, attachments, signals) answered anyone, with or
 * without a token. This builds the real preset against the test database and
 * reads as an anonymous caller, a signed-in caller from another workspace, and
 * a member of the project's workspace
 */
describe.skipIf(!DATABASE_URL)("private projects (db integration)", () => {
  const runId = crypto.randomUUID();
  const organizationId = crypto.randomUUID();
  const otherOrganizationId = crypto.randomUUID();
  const secretTitle = `Secret roadmap item ${runId}`;

  let pool: Pool;
  let db: typeof dbPool;
  let gqlSchema: GraphQLSchema;
  let resolvedPreset: unknown;

  let member: typeof users.$inferSelect;
  let outsider: typeof users.$inferSelect;

  let anonymousViewer: Viewer;
  let outsiderViewer: Viewer;
  let memberViewer: Viewer;

  // Every row id of the private project's tree, plus the public board's
  const ids: Record<string, string> = {};
  let privateSlug: string;
  let publicSlug: string;
  let inboundEmailKey: string;
  let privatePostNumber: number;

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
          username: `member-${runId}`,
          email: `member-${runId}@example.com`,
        },
        {
          identityProviderId: crypto.randomUUID(),
          name: "Outsider",
          username: `outsider-${runId}`,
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

    privateSlug = `private-${runId}`;
    publicSlug = `public-${runId}`;

    const [privateProject] = await db
      .insert(projects)
      .values({
        organizationId,
        name: "Private board",
        slug: privateSlug,
        isPublic: false,
      })
      .returning();
    const [publicProject] = await db
      .insert(projects)
      .values({ organizationId, name: "Public board", slug: publicSlug })
      .returning();
    ids.privateProject = privateProject.id;
    ids.publicProject = publicProject.id;
    inboundEmailKey = privateProject.inboundEmailKey;

    const [open] = await db
      .insert(statusTemplates)
      .values({ organizationId, name: "open", displayName: "Open" })
      .returning();
    ids.statusTemplate = open.id;

    const [privatePost] = await db
      .insert(posts)
      .values({
        projectId: privateProject.id,
        userId: member.id,
        title: secretTitle,
        description: "Only the workspace may read this",
        statusTemplateId: open.id,
      })
      .returning();
    const [publicPost] = await db
      .insert(posts)
      .values({
        projectId: publicProject.id,
        userId: member.id,
        title: "Dark mode",
        statusTemplateId: open.id,
      })
      .returning();
    ids.privatePost = privatePost.id;
    ids.publicPost = publicPost.id;
    privatePostNumber = privatePost.number as number;

    const [comment] = await db
      .insert(comments)
      .values({ postId: privatePost.id, userId: member.id, message: "Agreed" })
      .returning();
    ids.comment = comment.id;

    const [vote] = await db
      .insert(votes)
      .values({ postId: privatePost.id, userId: member.id, voteType: "up" })
      .returning();
    ids.vote = vote.id;

    const [postReaction, commentReaction] = await db
      .insert(reactions)
      .values([
        { postId: privatePost.id, userId: member.id, emoji: "🎉" },
        { commentId: comment.id, userId: member.id, emoji: "👍" },
      ])
      .returning();
    ids.postReaction = postReaction.id;
    ids.commentReaction = commentReaction.id;

    const [tag] = await db
      .insert(tags)
      .values({ projectId: privateProject.id, name: `tag-${runId}` })
      .returning();
    ids.tag = tag.id;

    const [postTag] = await db
      .insert(postTags)
      .values({ postId: privatePost.id, tagId: tag.id })
      .returning();
    ids.postTag = postTag.id;

    const [projectLink] = await db
      .insert(projectLinks)
      .values({ projectId: privateProject.id, url: "https://example.com" })
      .returning();
    ids.projectLink = projectLink.id;

    const [projectStatusConfig] = await db
      .insert(projectStatusConfigs)
      .values({ projectId: privateProject.id, statusTemplateId: open.id })
      .returning();
    ids.projectStatusConfig = projectStatusConfig.id;

    const [postStatusChange] = await db
      .insert(postStatusChanges)
      .values({
        postId: privatePost.id,
        toStatusTemplateId: open.id,
        changedById: member.id,
        note: "Planned",
      })
      .returning();
    ids.postStatusChange = postStatusChange.id;

    const [attachment] = await db
      .insert(attachments)
      .values({
        postId: privatePost.id,
        userId: member.id,
        url: "https://example.com/a.png",
        storageKey: `feedback/${member.id}/${runId}.png`,
        mimeType: "image/png",
        kind: "image",
      })
      .returning();
    ids.attachment = attachment.id;

    const [signalCluster] = await db
      .insert(signalClusters)
      .values({ projectId: privateProject.id, label: "Roadmap" })
      .returning();
    ids.signalCluster = signalCluster.id;

    const [signal] = await db
      .insert(signals)
      .values({
        organizationId,
        projectId: privateProject.id,
        source: "email",
        rawContent: "A private request",
      })
      .returning();
    ids.signal = signal.id;

    const [postReference] = await db
      .insert(postReferences)
      .values({
        sourceType: "comment",
        sourceId: comment.id,
        targetPostId: privatePost.id,
        refKind: "reference",
        organizationId,
      })
      .returning();
    ids.postReference = postReference.id;
  }, 60_000);

  afterAll(async () => {
    await db
      .delete(projects)
      .where(inArray(projects.id, [ids.privateProject, ids.publicProject]));
    await db
      .delete(statusTemplates)
      .where(inArray(statusTemplates.organizationId, [organizationId]));
    await db.delete(users).where(inArray(users.id, [member.id, outsider.id]));
    await pool.end();
  });

  /**
   * One read of the private project's tree: the query, its variables, and how
   * many private rows came back
   */
  type Read = {
    query: string;
    variables: () => Record<string, unknown>;
    found: (data: Record<string, unknown>) => number;
  };

  /** A single-row lookup: found when the field is non-null */
  const single = (
    field: string,
    args: string,
    variables: () => Record<string, unknown>,
  ): Read => ({
    query: `{ ${field}(${args}) { __typename } }`,
    variables,
    found: (data) => (data[field] ? 1 : 0),
  });

  /** A root connection: how many rows it lists */
  const list = (
    field: string,
    args: string,
    variables: () => Record<string, unknown>,
  ): Read => ({
    query: `{ ${field}(${args}) { totalCount nodes { __typename } } }`,
    variables,
    found: (data) =>
      ((data[field] as { totalCount: number } | null)?.totalCount ?? 0) +
      ((data[field] as { nodes: unknown[] } | null)?.nodes.length ?? 0),
  });

  /** Wrap a read so its variables are declared in the operation */
  const withVariables = (read: Read, declarations: string): Read => ({
    ...read,
    query: `query (${declarations}) ${read.query}`,
  });

  const READS: Record<string, Read> = {
    project: withVariables(
      single("project", "rowId: $id", () => ({ id: ids.privateProject })),
      "$id: UUID!",
    ),
    projectBySlugAndOrganizationId: withVariables(
      single(
        "projectBySlugAndOrganizationId",
        "slug: $slug, organizationId: $organizationId",
        () => ({ slug: privateSlug, organizationId }),
      ),
      "$slug: String!, $organizationId: UUID!",
    ),
    projectByInboundEmailKey: withVariables(
      single("projectByInboundEmailKey", "inboundEmailKey: $key", () => ({
        key: inboundEmailKey,
      })),
      "$key: String!",
    ),
    projects: withVariables(
      list(
        "projects",
        "condition: { organizationId: $organizationId, isPublic: false }",
        () => ({ organizationId }),
      ),
      "$organizationId: UUID!",
    ),
    post: withVariables(
      single("post", "rowId: $id", () => ({ id: ids.privatePost })),
      "$id: UUID!",
    ),
    postByProjectIdAndNumber: withVariables(
      single(
        "postByProjectIdAndNumber",
        "projectId: $projectId, number: $number",
        () => ({ projectId: ids.privateProject, number: privatePostNumber }),
      ),
      "$projectId: UUID!, $number: Int!",
    ),
    posts: withVariables(
      list("posts", "condition: { projectId: $projectId }", () => ({
        projectId: ids.privateProject,
      })),
      "$projectId: UUID!",
    ),
    postsBySearch: withVariables(
      list("posts", "filter: { title: { equalTo: $title } }", () => ({
        title: secretTitle,
      })),
      "$title: String!",
    ),
    comment: withVariables(
      single("comment", "rowId: $id", () => ({ id: ids.comment })),
      "$id: UUID!",
    ),
    comments: withVariables(
      list("comments", "condition: { postId: $postId }", () => ({
        postId: ids.privatePost,
      })),
      "$postId: UUID!",
    ),
    vote: withVariables(
      single("vote", "rowId: $id", () => ({ id: ids.vote })),
      "$id: UUID!",
    ),
    voteByPostIdAndUserId: withVariables(
      single(
        "voteByPostIdAndUserId",
        "postId: $postId, userId: $userId",
        () => ({ postId: ids.privatePost, userId: member.id }),
      ),
      "$postId: UUID!, $userId: UUID!",
    ),
    votes: withVariables(
      list("votes", "condition: { postId: $postId }", () => ({
        postId: ids.privatePost,
      })),
      "$postId: UUID!",
    ),
    postReaction: withVariables(
      single("reaction", "rowId: $id", () => ({ id: ids.postReaction })),
      "$id: UUID!",
    ),
    commentReaction: withVariables(
      single("reaction", "rowId: $id", () => ({ id: ids.commentReaction })),
      "$id: UUID!",
    ),
    reactions: withVariables(
      list("reactions", "condition: { userId: $userId }", () => ({
        userId: member.id,
      })),
      "$userId: UUID!",
    ),
    tag: withVariables(
      single("tag", "rowId: $id", () => ({ id: ids.tag })),
      "$id: UUID!",
    ),
    tags: withVariables(
      list("tags", "condition: { projectId: $projectId }", () => ({
        projectId: ids.privateProject,
      })),
      "$projectId: UUID!",
    ),
    postTag: withVariables(
      single("postTag", "rowId: $id", () => ({ id: ids.postTag })),
      "$id: UUID!",
    ),
    postTags: withVariables(
      list("postTags", "condition: { postId: $postId }", () => ({
        postId: ids.privatePost,
      })),
      "$postId: UUID!",
    ),
    projectLink: withVariables(
      single("projectLink", "rowId: $id", () => ({ id: ids.projectLink })),
      "$id: UUID!",
    ),
    projectLinks: withVariables(
      list("projectLinks", "condition: { projectId: $projectId }", () => ({
        projectId: ids.privateProject,
      })),
      "$projectId: UUID!",
    ),
    projectStatusConfig: withVariables(
      single("projectStatusConfig", "rowId: $id", () => ({
        id: ids.projectStatusConfig,
      })),
      "$id: UUID!",
    ),
    projectStatusConfigs: withVariables(
      list(
        "projectStatusConfigs",
        "condition: { projectId: $projectId }",
        () => ({ projectId: ids.privateProject }),
      ),
      "$projectId: UUID!",
    ),
    postStatusChange: withVariables(
      single("postStatusChange", "rowId: $id", () => ({
        id: ids.postStatusChange,
      })),
      "$id: UUID!",
    ),
    postStatusChanges: withVariables(
      list("postStatusChanges", "condition: { postId: $postId }", () => ({
        postId: ids.privatePost,
      })),
      "$postId: UUID!",
    ),
    attachment: withVariables(
      single("attachment", "rowId: $id", () => ({ id: ids.attachment })),
      "$id: UUID!",
    ),
    attachments: withVariables(
      list("attachments", "condition: { postId: $postId }", () => ({
        postId: ids.privatePost,
      })),
      "$postId: UUID!",
    ),
    signal: withVariables(
      single("signal", "rowId: $id", () => ({ id: ids.signal })),
      "$id: UUID!",
    ),
    signals: withVariables(
      list("signals", "condition: { projectId: $projectId }", () => ({
        projectId: ids.privateProject,
      })),
      "$projectId: UUID!",
    ),
    signalCluster: withVariables(
      single("signalCluster", "rowId: $id", () => ({ id: ids.signalCluster })),
      "$id: UUID!",
    ),
    signalClusters: withVariables(
      list("signalClusters", "condition: { projectId: $projectId }", () => ({
        projectId: ids.privateProject,
      })),
      "$projectId: UUID!",
    ),
    postReference: withVariables(
      single("postReference", "rowId: $id", () => ({ id: ids.postReference })),
      "$id: UUID!",
    ),
    postReferences: withVariables(
      list("postReferences", "condition: { targetPostId: $postId }", () => ({
        postId: ids.privatePost,
      })),
      "$postId: UUID!",
    ),
    // Nested connections under rows anyone may read (the author, the
    // workspace's status) must not reach into the private board
    userConnections: {
      query: /* GraphQL */ `
        query ($id: UUID!) {
          user(rowId: $id) {
            posts { totalCount nodes { title } }
            comments { totalCount }
            votes { totalCount }
            reactions { totalCount }
            attachments { totalCount }
            postStatusChangesByChangedById { totalCount }
          }
        }
      `,
      variables: () => ({ id: member.id }),
      found: (data) => {
        const user = data.user as Record<string, { totalCount: number }>;
        // the public board's post is the one row the author may show
        return Object.values(user).reduce((n, c) => n + c.totalCount, 0) - 1;
      },
    },
    statusTemplateConnections: {
      query: /* GraphQL */ `
        query ($id: UUID!, $projectId: UUID!) {
          statusTemplate(rowId: $id) {
            posts(condition: { projectId: $projectId }) { totalCount }
            projectStatusConfigs { totalCount }
            postStatusChangesByToStatusTemplateId { totalCount }
          }
        }
      `,
      variables: () => ({
        id: ids.statusTemplate,
        projectId: ids.privateProject,
      }),
      found: (data) =>
        Object.values(
          data.statusTemplate as Record<string, { totalCount: number }>,
        ).reduce((n, c) => n + c.totalCount, 0),
    },
    // Duplicate detection reads post titles too
    similarPosts: {
      query: /* GraphQL */ `
        query ($projectId: UUID!, $content: String!) {
          similarPosts(projectId: $projectId, content: $content) { id }
        }
      `,
      variables: () => ({
        projectId: ids.privateProject,
        content: secretTitle,
      }),
      found: (data) => (data.similarPosts as unknown[]).length,
    },
  };

  describe.each([
    ["an anonymous caller", () => anonymousViewer],
    ["a signed-in caller from another workspace", () => outsiderViewer],
  ])("for %s", (_, viewer) => {
    test.each(Object.keys(READS))(
      "%s hides the private project",
      async (name) => {
        const read = READS[name];
        const result = await run(viewer(), read.query, read.variables());

        expect(result.errors).toBeUndefined();
        expect(read.found(result.data ?? {})).toBe(0);
      },
    );

    // `users` and `statusTemplates` are readable by anyone; a relation filter
    // on them must not test whether a private post matches
    test.each([
      ["users", "rowId: $id", () => member.id],
      ["statusTemplates", "rowId: $id", () => ids.statusTemplate],
    ])(
      "filtering %s by a private post's title reveals nothing",
      async (field, condition, id) => {
        const result = await run(
          viewer(),
          /* GraphQL */ `
            query ($id: UUID!, $title: String!) {
              ${field}(
                condition: { ${condition} }
                filter: { posts: { some: { title: { equalTo: $title } } } }
              ) {
                totalCount
              }
            }
          `,
          { id: id(), title: secretTitle },
        );

        const count = (
          result.data?.[field] as { totalCount: number } | undefined
        )?.totalCount;
        expect(result.errors !== undefined || count === 0).toBe(true);
      },
    );
  });

  describe("for a member of the project's workspace", () => {
    test.each(Object.keys(READS))(
      "%s shows the private project",
      async (name) => {
        const read = READS[name];
        const result = await run(memberViewer, read.query, read.variables());

        expect(result.errors).toBeUndefined();
        expect(read.found(result.data ?? {})).toBeGreaterThan(0);
      },
    );
  });

  test("the exported schema the server runs hides a private project", async () => {
    // The server runs the schema exported by `bun graphql:generate`, where the
    // check is serialized code rather than the plugin itself
    const { schema: exported } = await import(
      "generated/graphql/schema.executable"
    );
    const read = READS.posts;
    const found = async (viewer: Viewer) => {
      const result = await run(viewer, read.query, read.variables(), exported);
      expect(result.errors).toBeUndefined();
      return read.found(result.data ?? {});
    };

    expect(await found(anonymousViewer)).toBe(0);
    expect(await found(outsiderViewer)).toBe(0);
    expect(await found(memberViewer)).toBeGreaterThan(0);
  }, 60_000);

  test("a token's workspaces count only for a signed-in caller", async () => {
    const read = READS.project;
    const result = await run(
      { observer: null, organizations: [{ id: organizationId }] },
      read.query,
      read.variables(),
    );

    expect(result.errors).toBeUndefined();
    expect(read.found(result.data ?? {})).toBe(0);
  });

  test("a public project and its posts stay readable without a token", async () => {
    const result = await run(
      anonymousViewer,
      /* GraphQL */ `
        query ($slug: String!, $organizationId: UUID!) {
          projectBySlugAndOrganizationId(
            slug: $slug
            organizationId: $organizationId
          ) {
            rowId
            posts { totalCount nodes { title } }
          }
        }
      `,
      { slug: publicSlug, organizationId },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data?.projectBySlugAndOrganizationId).toEqual({
      rowId: ids.publicProject,
      posts: { totalCount: 1, nodes: [{ title: "Dark mode" }] },
    });
  });

  test("a workspace's board list shows a non-member its public projects only", async () => {
    const query = /* GraphQL */ `
      query ($organizationId: UUID!) {
        projects(condition: { organizationId: $organizationId }) {
          nodes { rowId }
        }
      }
    `;
    const rowIds = (result: Result) =>
      (
        (result.data?.projects as { nodes: Array<{ rowId: string }> } | null)
          ?.nodes ?? []
      )
        .map((node) => node.rowId)
        .sort();

    expect(
      rowIds(await run(outsiderViewer, query, { organizationId })),
    ).toEqual([ids.publicProject]);
    expect(rowIds(await run(memberViewer, query, { organizationId }))).toEqual(
      [ids.privateProject, ids.publicProject].sort(),
    );
  });
});
