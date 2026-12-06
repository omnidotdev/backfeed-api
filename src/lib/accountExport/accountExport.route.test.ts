import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../db/schema";
import {
  attachments,
  comments,
  notificationPreferences,
  postTags,
  posts,
  projectLinks,
  projects,
  reactions,
  signals,
  statusTemplates,
  tags,
  users,
  votes,
} from "../db/schema";
import { createAccountExportRoutes } from "./accountExport.route";

import type { ExportDb } from "./accountExport.service";

const KEY = "test-export-service-key";

/** A database that fails the test if the route reaches it */
const untouchableDb = {
  select: () => {
    throw new Error("the database must not be read");
  },
} as unknown as ExportDb;

const routes = (
  overrides: Partial<Parameters<typeof createAccountExportRoutes>[0]> = {},
) =>
  createAccountExportRoutes({
    serviceKey: () => KEY,
    db: untouchableDb,
    ...overrides,
  });

const call = (
  app: ReturnType<typeof createAccountExportRoutes>,
  path: string,
  authorization?: string,
) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      headers: authorization ? { authorization } : {},
    }),
  );

const SOME_USER = "11111111-1111-4111-8111-111111111111";

describe("GET /account-export/:userId authentication", () => {
  test("refuses with 503 when the service key is unset or blank", async () => {
    for (const key of [undefined, "", "  "]) {
      const res = await call(
        routes({ serviceKey: () => key }),
        `/account-export/${SOME_USER}`,
        `Bearer ${KEY}`,
      );
      expect(res.status).toBe(503);
    }
  });

  test("refuses with 401 when the key is missing or wrong", async () => {
    const app = routes();
    expect((await call(app, `/account-export/${SOME_USER}`)).status).toBe(401);
    expect(
      (await call(app, `/account-export/${SOME_USER}`, "Bearer nope")).status,
    ).toBe(401);
    expect(
      (await call(app, `/account-export/${SOME_USER}`, `Basic ${KEY}`)).status,
    ).toBe(401);
  });

  test("refuses a user's session token", async () => {
    const res = await call(
      routes(),
      `/account-export/${SOME_USER}`,
      "Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMTExMTExMSJ9.c2ln",
    );
    expect(res.status).toBe(401);
  });

  test("rejects ids that are not UUIDs with 400", async () => {
    const app = routes();
    expect(
      (await call(app, "/account-export/not-a-uuid", `Bearer ${KEY}`)).status,
    ).toBe(400);
    expect(
      (
        await call(
          app,
          `/account-export/${SOME_USER}?personalWorkspaceId=nope`,
          `Bearer ${KEY}`,
        )
      ).status,
    ).toBe(400);
  });

  test("answers a database failure with a generic 500", async () => {
    const res = await call(
      routes({
        db: {
          select: () => {
            throw new Error("connect ECONNREFUSED 10.0.0.1:5432");
          },
        } as unknown as ExportDb,
      }),
      `/account-export/${SOME_USER}`,
      `Bearer ${KEY}`,
    );
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).not.toContain("ECONNREFUSED");
    expect(JSON.parse(body)).toEqual({
      error: "Account data is unavailable, try again later",
    });
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("account export (db integration)", () => {
  const runId = crypto.randomUUID();
  const holderIdpId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  const teamWorkspaceId = crypto.randomUUID();

  // Seeded secrets and capability links that must never reach an archive
  const INBOUND_KEY = `inbound-${runId}`;
  const TEAM_INBOUND_KEY = `team-inbound-${runId}`;
  const STORAGE_KEY = `attachments/${runId}/secret-object.png`;
  const ATTACHMENT_URL = `https://api.example.test/api/attachments/file/${encodeURIComponent(STORAGE_KEY)}`;
  const SIGNED_AVATAR = `https://img.example.test/a.png?signature=SIGNED-${runId}`;
  const PROJECT_IMAGE = `https://api.example.test/api/attachments/file/project-${runId}.png`;
  const LQIP = `data:image/webp;base64,LQIP${runId}`;

  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const ids = {
    holder: "",
    other: "",
    project: "",
    teamProject: "",
    holderPostOnTeam: "",
  };
  const projectIds: string[] = [];
  const userIds: string[] = [];

  const exportFor = (path: string, pageSize = 2) =>
    call(
      createAccountExportRoutes({
        serviceKey: () => KEY,
        db,
        pageSize,
        now: () => new Date("2026-12-05T00:00:00.000Z"),
      }),
      path,
      `Bearer ${KEY}`,
    );

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    db = drizzle({ client: pool, schema, casing: "snake_case" });

    const [holder, other] = await db
      .insert(users)
      .values([
        {
          identityProviderId: holderIdpId,
          name: "Holder",
          username: `holder-${runId}`,
          email: `holder-${runId}@example.test`,
          avatarUrl: SIGNED_AVATAR,
        },
        {
          identityProviderId: crypto.randomUUID(),
          name: "Other",
          username: `other-${runId}`,
          email: `other-${runId}@example.test`,
          avatarUrl: SIGNED_AVATAR,
        },
      ])
      .returning();
    ids.holder = holder!.id;
    ids.other = other!.id;
    userIds.push(ids.holder, ids.other);

    const [status] = await db
      .insert(statusTemplates)
      .values([
        {
          organizationId: workspaceId,
          name: `planned-${runId}`,
          displayName: "Planned",
        },
        {
          organizationId: teamWorkspaceId,
          name: `team-status-${runId}`,
          displayName: "Team status",
        },
      ])
      .returning();

    const [project, teamProject] = await db
      .insert(projects)
      .values([
        {
          name: "Personal board",
          slug: `personal-${runId}`,
          organizationId: workspaceId,
          image: PROJECT_IMAGE,
          inboundEmailKey: INBOUND_KEY,
        },
        {
          name: "Team board",
          slug: `team-${runId}`,
          organizationId: teamWorkspaceId,
          inboundEmailKey: TEAM_INBOUND_KEY,
        },
      ])
      .returning();
    ids.project = project!.id;
    ids.teamProject = teamProject!.id;
    projectIds.push(ids.project, ids.teamProject);

    await db.insert(projectLinks).values({
      projectId: ids.project,
      url: "https://example.test/home",
      title: "Home",
    });
    const [tag] = await db
      .insert(tags)
      .values({ projectId: ids.project, name: "ux", color: "#22c55e" })
      .returning();

    // Five posts on the personal board, so they span pages (page size 2)
    const boardPosts = await db
      .insert(posts)
      .values(
        Array.from({ length: 5 }, (_, i) => ({
          title: `Board post ${i}`,
          description: "details",
          projectId: ids.project,
          userId: i === 0 ? ids.other : ids.holder,
          statusTemplateId: status!.id,
        })),
      )
      .returning();
    const firstPost = boardPosts[0]!;

    const [teamPost] = await db
      .insert(posts)
      .values([
        {
          title: "Holder's post on a team board",
          projectId: ids.teamProject,
          userId: ids.holder,
        },
        {
          title: `Team-only post ${runId}`,
          projectId: ids.teamProject,
          userId: ids.other,
        },
      ])
      .returning();
    ids.holderPostOnTeam = teamPost!.id;

    await db.insert(postTags).values({
      postId: firstPost.id,
      tagId: tag!.id,
    });
    await db.insert(votes).values([
      { postId: firstPost.id, userId: ids.holder, voteType: "up" },
      { postId: firstPost.id, userId: ids.other, voteType: "down" },
      { postId: ids.holderPostOnTeam, userId: ids.holder, voteType: "up" },
    ]);
    await db.insert(comments).values([
      { postId: firstPost.id, userId: ids.other, message: "Agreed" },
      { postId: firstPost.id, userId: ids.holder, message: "Thanks" },
      {
        postId: ids.holderPostOnTeam,
        userId: ids.holder,
        message: "On a team board",
      },
    ]);
    await db.insert(reactions).values({
      postId: firstPost.id,
      userId: ids.holder,
      emoji: "+1",
    });
    await db.insert(attachments).values({
      postId: firstPost.id,
      userId: ids.holder,
      url: ATTACHMENT_URL,
      storageKey: STORAGE_KEY,
      mimeType: "image/png",
      fileSize: 1234,
      kind: "image",
      width: 10,
      height: 10,
      lqip: LQIP,
    });
    await db.insert(signals).values([
      {
        organizationId: workspaceId,
        projectId: ids.project,
        userId: ids.holder,
        source: "email",
        rawContent: "Please add dark mode",
        sourceMetadata: { from: "fan@example.test" },
      },
      {
        organizationId: teamWorkspaceId,
        source: "web",
        rawContent: `Team signal ${runId}`,
      },
    ]);
    await db.insert(notificationPreferences).values({
      userId: ids.holder,
      postUpdates: false,
    });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db
      .delete(signals)
      .where(inArray(signals.organizationId, [workspaceId, teamWorkspaceId]));
    await db.delete(projects).where(inArray(projects.id, projectIds));
    await db
      .delete(statusTemplates)
      .where(
        inArray(statusTemplates.organizationId, [workspaceId, teamWorkspaceId]),
      );
    await db.delete(users).where(inArray(users.id, userIds));
    await pool.end();
  });

  test("streams the holder's records and personal workspace as valid JSON", async () => {
    const res = await exportFor(
      `/account-export/${holderIdpId}?personalWorkspaceId=${workspaceId}`,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("content-length")).toBeNull();

    const raw = await res.text();
    const body = JSON.parse(raw);

    expect(Object.keys(body)).toEqual([
      "product",
      "exportedAt",
      "user",
      "workspace",
      "notIncluded",
    ]);
    expect(body.product).toBe("Backfeed");
    expect(body.exportedAt).toBe("2026-12-05T00:00:00.000Z");
    for (const entry of body.notIncluded) {
      expect(Object.keys(entry).sort()).toEqual(["how", "what"]);
    }

    // The person: their own posts, votes, and comments on any board
    expect(body.user.profile).toMatchObject({
      id: ids.holder,
      email: `holder-${runId}@example.test`,
    });
    expect(body.user.profile.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(body.user.posts).toHaveLength(5);
    expect(
      body.user.posts.some(
        (p: { project: { workspaceId: string } }) =>
          p.project.workspaceId === teamWorkspaceId,
      ),
    ).toBe(true);
    expect(body.user.votes).toHaveLength(2);
    expect(
      body.user.comments.map((c: { message: string }) => c.message).sort(),
    ).toEqual(["On a team board", "Thanks"]);
    expect(body.user.reactions).toEqual([
      expect.objectContaining({ emoji: "+1" }),
    ]);
    expect(body.user.attachments).toEqual([
      expect.objectContaining({ mimeType: "image/png", fileSize: 1234 }),
    ]);
    expect(body.user.signals).toHaveLength(1);
    expect(body.user.notificationPreferences).toMatchObject({
      postUpdates: false,
    });

    // The personal workspace, spanning pages
    expect(body.workspace.workspaceId).toBe(workspaceId);
    expect(body.workspace.statuses).toHaveLength(1);
    expect(body.workspace.projects).toHaveLength(1);
    const [project] = body.workspace.projects;
    expect(project.slug).toBe(`personal-${runId}`);
    expect(project.links).toEqual([
      { url: "https://example.test/home", title: "Home", order: 0 },
    ]);
    expect(project.tags).toHaveLength(1);
    expect(project.posts).toHaveLength(5);

    const first = project.posts.find(
      (p: { title: string }) => p.title === "Board post 0",
    );
    expect(first.submitter).toMatchObject({ id: ids.other, name: "Other" });
    expect(first.upvotes).toBe(1);
    expect(first.downvotes).toBe(1);
    expect(first.status).toMatchObject({ displayName: "Planned" });
    expect(first.comments).toHaveLength(2);
    expect(first.tagIds).toHaveLength(1);
    expect(first.reactionCounts).toEqual([{ emoji: "+1", count: 1 }]);
    expect(first.attachments).toHaveLength(1);
    expect(body.workspace.signals).toEqual([
      expect.objectContaining({
        content: "Please add dark mode",
        sourceMetadata: { from: "fan@example.test" },
      }),
    ]);

    // Only the given workspace: the team board's content stays out, apart
    // from the holder's own post there (listed under the person)
    expect(raw).not.toContain(`Team-only post ${runId}`);
    expect(raw).not.toContain(`Team signal ${runId}`);
    expect(raw).not.toContain(`team-status-${runId}`);
    expect(raw).not.toContain(`other-${runId}@example.test`);

    // No secrets or capability links
    expect(raw).not.toContain(INBOUND_KEY);
    expect(raw).not.toContain(TEAM_INBOUND_KEY);
    expect(raw).not.toContain(STORAGE_KEY);
    expect(raw).not.toContain(encodeURIComponent(STORAGE_KEY));
    expect(raw).not.toContain("SIGNED");
    expect(raw).not.toContain(PROJECT_IMAGE);
    expect(raw).not.toContain(`LQIP${runId}`);
    expect(raw).not.toMatch(
      /"(inboundEmailKey|storageKey|avatarUrl|image|lqip|embedding|centroid)":/,
    );
  });

  test("lists the person alone when no workspace is given", async () => {
    const res = await exportFor(`/account-export/${holderIdpId}`);
    const body = JSON.parse(await res.text());

    expect(res.status).toBe(200);
    expect(body.workspace).toBeNull();
    expect(body.user.posts).toHaveLength(5);
  });

  test("returns an empty export for someone Backfeed has never seen", async () => {
    const emptyWorkspace = crypto.randomUUID();
    const res = await exportFor(
      `/account-export/${crypto.randomUUID()}?personalWorkspaceId=${emptyWorkspace}`,
    );
    const body = JSON.parse(await res.text());

    expect(res.status).toBe(200);
    expect(body.user.profile).toBeNull();
    expect(body.user.posts).toEqual([]);
    expect(body.user.votes).toEqual([]);
    expect(body.workspace).toEqual({
      workspaceId: emptyWorkspace,
      statuses: [],
      projects: [],
      signals: [],
      references: [],
    });
  });
});
