import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

import { cors } from "@elysiajs/cors";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Elysia } from "elysia";
import { parse } from "graphql";
import { Pool } from "pg";
import { execute, hookArgs } from "postgraphile/grafast";

import * as schema from "../db/schema";
import { posts, projects, signals, statusTemplates, users } from "../db/schema";
import { cleanPageUrl, removeIntakeKey, rotateIntakeKey } from "./intake";
import { createIntakeRoutes } from "./intake.route";

import type { dbPool } from "../db/db";

const DATABASE_URL = process.env.DATABASE_URL;

const realAuthz = { ...(await import("lib/authz")) };
const realModeration = { ...(await import("lib/moderation")) };
const realOrgSlug = { ...(await import("lib/idp/orgSlug")) };

test("a page address loses its query string and fragment", () => {
  expect(cleanPageUrl("https://shop.example/cart?token=abc#step")).toBe(
    "https://shop.example/cart",
  );
  expect(cleanPageUrl("javascript:alert(1)")).toBeNull();
  expect(cleanPageUrl("not a url")).toBeNull();
});

describe.skipIf(!DATABASE_URL)("feedback intake (db integration)", () => {
  const runId = crypto.randomUUID();
  const organizationId = crypto.randomUUID();
  let isAdmin = true;

  let pool: Pool;
  let db: typeof dbPool;
  let user: typeof users.$inferSelect;
  let projectId: string;
  let key: string;

  // As the server mounts it: ahead of the CORS plugin, which knows only
  // Backfeed's own origins
  const createApp = (maxPerHour?: number) =>
    new Elysia()
      .use(createIntakeRoutes(db, maxPerHour))
      .use(cors({ origin: ["https://backfeed.omni.dev"] }));

  const send = (
    app: ReturnType<typeof createApp>,
    body: Record<string, unknown>,
    intakeKey = key,
  ) =>
    app.handle(
      new Request("http://localhost/intake/feedback", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://shop.example",
          "x-backfeed-key": intakeKey,
        },
        body: JSON.stringify(body),
      }),
    );

  const inbox = () =>
    db.select().from(signals).where(eq(signals.projectId, projectId));

  const mutate = async (
    field: string,
    variables: Record<string, unknown>,
    observer: typeof user | null = user,
  ) => {
    const { schema: exported } = await import(
      "generated/graphql/schema.executable"
    );
    const args = {
      schema: exported,
      document: parse(field),
      variableValues: variables,
      contextValue: { observer, organizations: [{ id: organizationId }], db },
    };
    await hookArgs(args as never, {} as never, {} as never);
    return (await execute(args as never)) as {
      data?: Record<string, unknown> | null;
      errors?: Array<{ message: string }>;
    };
  };

  beforeAll(async () => {
    mock.module("lib/authz", () => ({
      ...realAuthz,
      checkPermission: async () => isAdmin,
    }));

    mock.module("lib/moderation", () => ({
      ...realModeration,
      moderateText: async (text: string) => ({ flagged: /damn/.test(text) }),
    }));
    mock.module("lib/idp/orgSlug", () => ({ getOrgSlug: async () => "acme" }));

    pool = new Pool({ connectionString: DATABASE_URL });
    db = drizzle({ client: pool, schema, casing: "snake_case" });

    [user] = await db
      .insert(users)
      .values({
        identityProviderId: crypto.randomUUID(),
        name: "Admin",
        email: `intake-${runId}@example.com`,
      })
      .returning();
    const [project] = await db
      .insert(projects)
      .values({ organizationId, name: "Intake", slug: `intake-${runId}` })
      .returning();
    projectId = project.id;
    expect(project.intakeKey).toBeNull();
    key = await rotateIntakeKey(db, projectId);
  });

  afterAll(async () => {
    mock.module("lib/authz", () => realAuthz);
    mock.module("lib/moderation", () => realModeration);
    mock.module("lib/idp/orgSlug", () => realOrgSlug);
    await db
      .delete(projects)
      .where(eq(projects.organizationId, organizationId));
    await db
      .delete(statusTemplates)
      .where(eq(statusTemplates.organizationId, organizationId));
    await db.delete(users).where(eq(users.id, user.id));
    await pool.end();
  });

  test("feedback lands pending in the project's inbox, never on the board", async () => {
    const response = await send(createApp(), {
      message: "  Add dark mode  ",
      type: "question",
      pageUrl: "https://shop.example/cart?email=a@b.co",
    });

    expect(response.status).toBe(200);
    expect(await inbox()).toMatchObject([
      {
        organizationId,
        status: "pending",
        source: "widget",
        type: "question",
        rawContent: "Add dark mode",
        sourceMetadata: { pageUrl: "https://shop.example/cart" },
        userId: null,
        postId: null,
        embedding: null,
      },
    ]);
    expect(
      await db.select().from(posts).where(eq(posts.projectId, projectId)),
    ).toHaveLength(0);
  });

  test("any site may send, and a refusal is readable there too", async () => {
    const app = createApp();
    const preflight = await app.handle(
      new Request("http://localhost/intake/feedback", {
        method: "OPTIONS",
        headers: {
          origin: "https://shop.example",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type,x-backfeed-key",
        },
      }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain(
      "x-backfeed-key",
    );

    const refusals = [
      await send(app, { message: "Hi" }, "bfk_wrong"),
      await send(app, { message: "   " }),
      await send(app, { message: "x".repeat(5001) }),
      await send(app, { message: "Hi", type: "nonsense" }),
    ];
    expect(refusals.map(({ status }) => status)).toEqual([404, 400, 422, 422]);

    for (const response of [preflight, ...refusals]) {
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    }
  });

  test("a retry and a bot are answered as usual but not stored", async () => {
    const app = createApp();
    const before = (await inbox()).length;

    await send(app, { message: "Slow export", externalId: "form-1" });
    const retry = await send(app, {
      message: "Slow export",
      externalId: "form-1",
    });
    const bot = await send(app, {
      message: "Buy now",
      website: "spam.example",
    });

    expect([retry.status, bot.status]).toEqual([200, 200]);
    expect(await inbox()).toHaveLength(before + 1);
  });

  test("a project takes only so much feedback an hour", async () => {
    const app = createApp(1);
    expect((await send(app, { message: "One" })).status).toBe(200);
    expect((await send(app, { message: "Two" })).status).toBe(429);
  });

  test("flagged feedback is kept and marked, but refused by the board", async () => {
    const response = await send(createApp(), {
      message: "The damn export hangs",
      externalId: "flagged-1",
    });
    expect(response.status).toBe(200);

    const signal = (await inbox()).find(({ rawContent }) =>
      rawContent.startsWith("The damn"),
    )!;
    expect(signal.sourceMetadata).toMatchObject({ flagged: true });

    const promote = (input: Record<string, unknown>) =>
      mutate(
        `mutation ($input: PromoteSignalToPostInput!) {
          promoteSignalToPost(input: $input) { title }
        }`,
        { input: { signalId: signal.id, ...input } },
      );

    // The original text goes on the post unless it is replaced
    for (const input of [{}, { title: "Export hangs" }]) {
      const refused = await promote(input);
      expect(refused.errors?.[0]?.message).toContain("content check");
    }
    const kept = await promote({ title: "Export hangs", description: "" });
    expect(kept.errors).toBeUndefined();
  });

  test("a draft finds the ideas already on a public board", async () => {
    const app = createApp();
    const match = async (draft: string) => {
      const response = await app.handle(
        new Request("http://localhost/intake/matches", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-backfeed-key": key,
          },
          body: JSON.stringify({ draft }),
        }),
      );
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      return ((await response.json()) as { matches: unknown[] }).matches;
    };
    const boardUrl = async () =>
      (
        (await (await send(app, { message: "Hello" })).json()) as {
          boardUrl: string | null;
        }
      ).boardUrl;

    expect(await match("export hangs")).toMatchObject([
      { title: "Export hangs", url: expect.stringContaining("/@acme/intake-") },
    ]);
    expect(await match("zebra crossing colors")).toEqual([]);
    expect(await boardUrl()).toEndWith(`/@acme/intake-${runId}`);

    // A private board is nobody else's to see
    await db
      .update(projects)
      .set({ isPublic: false })
      .where(eq(projects.id, projectId));
    expect(await match("export hangs")).toEqual([]);
    expect(await boardUrl()).toBeNull();
    await db
      .update(projects)
      .set({ isPublic: true })
      .where(eq(projects.id, projectId));
  });

  test("replacing or removing the key stops the old one", async () => {
    const old = key;
    const result = await mutate(
      "mutation ($id: UUID!) { rotateIntakeKey(projectId: $id) }",
      { id: projectId },
    );
    expect(result.errors).toBeUndefined();
    key = result.data?.rotateIntakeKey as string;

    const app = createApp();
    expect((await send(app, { message: "Old" }, old)).status).toBe(404);
    expect((await send(app, { message: "New" })).status).toBe(200);

    await removeIntakeKey(db, projectId);
    expect((await send(app, { message: "Off" })).status).toBe(404);
  });

  test("dismissed feedback leaves the inbox and can come back", async () => {
    const [signal] = await inbox();
    const run = async (name: string) =>
      (
        await mutate(`mutation ($id: UUID!) { ${name}(signalId: $id) }`, {
          id: signal.id,
        })
      ).data?.[name];

    expect(await run("restoreSignal")).toBe(false);
    expect(await run("dismissSignal")).toBe(true);
    expect(await run("dismissSignal")).toBe(false);
    expect(await run("restoreSignal")).toBe(true);
  });

  test("a promoted post carries the text the admin kept", async () => {
    const [signal] = await inbox();
    const result = await mutate(
      `mutation ($input: PromoteSignalToPostInput!) {
        promoteSignalToPost(input: $input) { title description merged }
      }`,
      { input: { signalId: signal.id, title: "Dark mode", description: "" } },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data?.promoteSignalToPost).toEqual({
      title: "Dark mode",
      description: null,
      merged: false,
    });

    // Already on the board, so there is nothing left to dismiss
    const dismissed = await mutate(
      "mutation ($id: UUID!) { dismissSignal(signalId: $id) }",
      { id: signal.id },
    );
    expect(dismissed.data?.dismissSignal).toBe(false);
  });

  test("only an admin of the workspace manages intake", async () => {
    const [signal] = await inbox();
    const calls: Array<[string, string]> = [
      ["mutation ($id: UUID!) { rotateIntakeKey(projectId: $id) }", projectId],
      ["mutation ($id: UUID!) { removeIntakeKey(projectId: $id) }", projectId],
      ["mutation ($id: UUID!) { dismissSignal(signalId: $id) }", signal.id],
      ["mutation ($id: UUID!) { restoreSignal(signalId: $id) }", signal.id],
    ];

    isAdmin = false;
    try {
      for (const [mutation, id] of calls) {
        expect((await mutate(mutation, { id })).errors?.[0]?.message).toBe(
          "Insufficient permissions",
        );
        expect(
          (await mutate(mutation, { id }, null)).errors?.[0]?.message,
        ).toBe("Unauthorized");
      }
    } finally {
      isAdmin = true;
    }

    const [project] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId));
    expect(project.intakeKey).toBeNull();
  });
});
