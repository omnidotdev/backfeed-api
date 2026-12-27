import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../db/schema";
import {
  comments,
  notifications,
  posts,
  projects,
  signals,
  statusTemplates,
  users,
  votes,
} from "../db/schema";
import {
  getNotifications,
  getUnreadNotificationCount,
  notifyOnComment,
  notifyStatusChangeInApp,
} from "./center";
import { notifyStatusChange } from "./notify";
import { getStatusChangeRecipients } from "./recipients";

import type { EmailParams, NotificationProvider } from "@omnidotdev/providers";
import type { dbPool } from "../db/db";
import type { MembershipCheck } from "./audience";

const DATABASE_URL = process.env.DATABASE_URL;

/** Collects every email it is asked to send, for assertions */
const makeFakeNotifications = () => {
  const sent: EmailParams[] = [];
  const provider: NotificationProvider = {
    sendEmail: async (params) => {
      sent.push(params);
      return { success: true, messageId: "test" };
    },
  };
  return { provider, sent };
};

describe.skipIf(!DATABASE_URL)(
  "notifications reach only people who can still read the post (db integration)",
  () => {
    const runId = crypto.randomUUID();
    const organizationId = crypto.randomUUID();

    let pool: Pool;
    let db: typeof dbPool;

    /** Backfeed user ids and their IDP ids */
    const people: Record<
      "actor" | "member" | "departedVoter" | "departedReporter",
      { id: string; identityProviderId: string }
    > = {} as never;

    let privatePostId: string;
    let publicPostId: string;
    let departedCommentId: string;

    /** Warden as it stands now: only the actor and the member are members */
    const isMember: MembershipCheck = async (orgId, identityProviderIds) => {
      expect(orgId).toBe(organizationId);
      const current = new Set([
        people.actor.identityProviderId,
        people.member.identityProviderId,
      ]);
      return new Set(identityProviderIds.filter((id) => current.has(id)));
    };

    const wardenDown: MembershipCheck = async () => {
      throw new Error("AuthZ check failed: 503");
    };

    const mkUser = async (label: keyof typeof people) => {
      const [row] = await db
        .insert(users)
        .values({
          identityProviderId: crypto.randomUUID(),
          name: label,
          email: `${label}-${runId}@example.com`,
        })
        .returning();
      people[label] = {
        id: row.id,
        identityProviderId: row.identityProviderId,
      };
    };

    const mkPost = async (isPublic: boolean, statusTemplateId: string) => {
      const [project] = await db
        .insert(projects)
        .values({
          organizationId,
          name: isPublic ? "Public" : "Private",
          slug: `${isPublic ? "public" : "private"}-${runId}`,
          prefix: isPublic ? "PUB" : "PRV",
          isPublic,
        })
        .returning();

      const [post] = await db
        .insert(posts)
        .values({
          projectId: project.id,
          userId: people.actor.id,
          title: isPublic ? "Public roadmap item" : "Secret acquisition plan",
          statusTemplateId,
        })
        .returning();

      // Everyone upvoted or reported while they were members
      await db.insert(votes).values([
        { postId: post.id, userId: people.member.id, voteType: "up" },
        { postId: post.id, userId: people.departedVoter.id, voteType: "up" },
      ]);
      await db.insert(signals).values({
        organizationId,
        postId: post.id,
        userId: people.departedReporter.id,
        source: "widget",
        rawContent: "Please do this",
      });

      return post.id;
    };

    /** Notification rows written for a post, by recipient */
    const recipientsOf = async (postId: string, type: string) =>
      (
        await db
          .select({ userId: notifications.userId })
          .from(notifications)
          .where(
            and(eq(notifications.postId, postId), eq(notifications.type, type)),
          )
      )
        .map((row) => row.userId)
        .sort();

    beforeAll(async () => {
      pool = new Pool({ connectionString: DATABASE_URL });
      db = drizzle({ client: pool, schema, casing: "snake_case" });

      await mkUser("actor");
      await mkUser("member");
      await mkUser("departedVoter");
      await mkUser("departedReporter");

      const [status] = await db
        .insert(statusTemplates)
        .values({ organizationId, name: "planned", displayName: "Planned" })
        .returning();

      privatePostId = await mkPost(false, status.id);
      publicPostId = await mkPost(true, status.id);

      const [comment] = await db
        .insert(comments)
        .values({
          postId: privatePostId,
          userId: people.departedVoter.id,
          message: "Written while still a member",
        })
        .returning();
      departedCommentId = comment.id;
    });

    afterAll(async () => {
      const ids = Object.values(people).map((person) => person.id);
      await db.delete(notifications).where(inArray(notifications.userId, ids));
      await db
        .delete(projects)
        .where(eq(projects.organizationId, organizationId));
      await db
        .delete(statusTemplates)
        .where(eq(statusTemplates.organizationId, organizationId));
      await db.delete(users).where(inArray(users.id, ids));
      await pool.end();
    });

    test("status emails for a private post skip people who left the workspace", async () => {
      const recipients = await getStatusChangeRecipients(
        db,
        privatePostId,
        people.actor.id,
        isMember,
      );

      expect(recipients.map((recipient) => recipient.id)).toEqual([
        people.member.id,
      ]);
    });

    test("status emails for a private post go to no one when membership cannot be checked", async () => {
      const recipients = await getStatusChangeRecipients(
        db,
        privatePostId,
        people.actor.id,
        wardenDown,
      );

      expect(recipients).toEqual([]);
    });

    test("status emails for a public post still reach every upvoter and reporter", async () => {
      const recipients = await getStatusChangeRecipients(
        db,
        publicPostId,
        people.actor.id,
        wardenDown,
      );

      expect(recipients.map((recipient) => recipient.id).sort()).toEqual(
        [
          people.member.id,
          people.departedVoter.id,
          people.departedReporter.id,
        ].sort(),
      );
    });

    test("a private post's title is never emailed to a former member", async () => {
      const { provider, sent } = makeFakeNotifications();

      const count = await notifyStatusChange(
        db,
        provider,
        privatePostId,
        people.actor.id,
        async () => "acme",
        isMember,
      );

      expect(count).toBe(1);
      expect(sent.map((email) => email.to)).toEqual([
        `member-${runId}@example.com`,
      ]);
    });

    test("in-app status notifications for a private post skip former members", async () => {
      await notifyStatusChangeInApp(
        db,
        privatePostId,
        people.actor.id,
        isMember,
      );

      expect(await recipientsOf(privatePostId, "status_change")).toEqual([
        people.member.id,
      ]);
    });

    test("in-app status notifications for a public post reach every follower", async () => {
      await notifyStatusChangeInApp(
        db,
        publicPostId,
        people.actor.id,
        wardenDown,
      );

      expect(await recipientsOf(publicPostId, "status_change")).toEqual(
        [
          people.member.id,
          people.departedVoter.id,
          people.departedReporter.id,
        ].sort(),
      );
    });

    test("a reply on a private post does not notify a former member", async () => {
      const [reply] = await db
        .insert(comments)
        .values({
          postId: privatePostId,
          userId: people.actor.id,
          message: "Replying",
          parentId: departedCommentId,
        })
        .returning();

      await notifyOnComment(
        db,
        {
          postId: privatePostId,
          commentId: reply.id,
          message: reply.message,
          authorId: people.actor.id,
          parentId: departedCommentId,
        },
        isMember,
      );

      expect(await recipientsOf(privatePostId, "reply")).toEqual([]);
    });

    test("notifications about a private post are hidden once the workspace is gone from the reader's claims", async () => {
      // Delivered while the reader was still a member
      await db.insert(notifications).values([
        {
          userId: people.departedReporter.id,
          type: "status_change",
          actorId: people.actor.id,
          postId: privatePostId,
          statusName: "Planned",
        },
        {
          userId: people.departedReporter.id,
          type: "mention",
          actorId: people.actor.id,
          postId: publicPostId,
        },
      ]);

      const reporterId = people.departedReporter.id;

      const asFormerMember = await getNotifications(db, reporterId, []);
      expect(asFormerMember.map((row) => row.postTitle)).not.toContain(
        "Secret acquisition plan",
      );
      expect(asFormerMember.map((row) => row.postTitle)).toContain(
        "Public roadmap item",
      );
      expect(await getUnreadNotificationCount(db, reporterId, [])).toBe(
        asFormerMember.length,
      );

      const asMember = await getNotifications(db, reporterId, [organizationId]);
      expect(asMember.map((row) => row.postTitle)).toContain(
        "Secret acquisition plan",
      );
      expect(
        await getUnreadNotificationCount(db, reporterId, [organizationId]),
      ).toBe(asMember.length);
    });
  },
);
