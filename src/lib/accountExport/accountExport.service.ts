/**
 * Backfeed's part of a person's "Download your data" archive, which Gatekeeper
 * assembles in the background and fetches from `GET /account-export/:userId`
 * (lib/accountExport/accountExport.route.ts).
 *
 * Every row is mapped onto an explicit whitelist of fields: nothing is spread
 * through, so a column added later never reaches an archive unless it is named
 * here. Never exported: a project's inbound email key (it works as a
 * credential for sending feedback into the project), attachment and image URLs
 * (anyone holding one can fetch the file), avatar URLs (they can be signed
 * image links), blur-up image data, and AI embeddings
 */

import { and, asc, eq, gt, sql } from "drizzle-orm";
import {
  attachments,
  comments,
  notificationPreferences,
  notifications,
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
} from "lib/db/schema";

import { EXPORT_PAGE_SIZE, isoTimestamp, paged } from "./jsonStream";

import type { SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { dbPool } from "lib/db/db";

/** The database the export reads */
export type ExportDb = Pick<typeof dbPool, "select">;

export interface BackfeedExportOptions {
  db: ExportDb;
  /** Rows per database page */
  pageSize?: number;
}

/** What the export is about, resolved before streaming starts */
interface ExportSubjects {
  /** The person's Backfeed user row, null when they never used Backfeed */
  user: {
    id: string;
    name: string;
    username: string | null;
    email: string;
    createdAt: string;
    updatedAt: string;
  } | null;
  /**
   * The personal workspace asked for, as Gatekeeper's organization id. Backfeed
   * stores that id directly on projects, statuses, and signals, so it needs
   * no translation
   */
  workspaceId: string | null;
}

/** What the export leaves out, and how the holder gets it */
const BACKFEED_NOT_INCLUDED: ReadonlyArray<{ what: string; how: string }> = [
  {
    what: "Attachment files (images and videos on feedback)",
    how: "Open the post in Backfeed to view or download each file. Every attachment's type, size, and dimensions are listed in this file",
  },
  {
    what: "Project images and profile pictures",
    how: "Download project images from each project's settings in Backfeed, and your profile picture from your Omni account settings",
  },
  {
    what: "Project inbound email addresses",
    how: "An inbound address lets anyone who has it send feedback into the project, so it is kept out of the archive. Find it in the project's settings in Backfeed",
  },
  {
    what: "Who voted on your workspace's feedback",
    how: "Each post lists its upvote and downvote counts; your own votes, on any board, are listed under your records",
  },
  {
    what: "AI text embeddings and theme centroids",
    how: "These are numbers Backfeed derives from feedback text to spot duplicates and group themes. The text they come from and the themes themselves are included",
  },
  {
    what: "Projects and feedback of team workspaces",
    how: "A team workspace's content belongs to that workspace; ask one of its owners or admins for it. Your own posts, votes, and comments there are listed under your records",
  },
  {
    what: "Plan, invoices, and payment details",
    how: "Billing is listed in the billing part of this archive",
  },
];

/** `column > cursor` for keyset paging, or nothing on the first page */
const after = (
  column: PgColumn,
  cursor: string | undefined,
): SQL | undefined => (cursor === undefined ? undefined : gt(column, cursor));

/**
 * Find the person's Backfeed user, keyed by their Gatekeeper id. Read before
 * the response starts, so a database that cannot be reached fails the request
 * cleanly instead of breaking a stream
 */
export const resolveExportSubjects = async (
  db: ExportDb,
  userId: string,
  personalWorkspaceId: string | undefined,
): Promise<ExportSubjects> => {
  const [user] = await db
    .select({
      id: users.id,
      name: users.name,
      username: users.username,
      email: users.email,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    })
    .from(users)
    .where(eq(users.identityProviderId, userId))
    .limit(1);

  return { user: user ?? null, workspaceId: personalWorkspaceId ?? null };
};

/**
 * The export document, with every collection a lazy paged read (see
 * lib/accountExport/jsonStream). `user` holds what the person themself wrote
 * or did, on any board; `workspace` holds the personal workspace's projects,
 * feedback, statuses, and signals
 */
export const backfeedExportDocument = (
  options: BackfeedExportOptions,
  subjects: ExportSubjects,
  exportedAt: Date,
) => {
  const { db, pageSize = EXPORT_PAGE_SIZE } = options;

  /** A paged read keyed by the row's `id` */
  const page = <Row extends { id: string }, Out>(
    fetchPage: (cursor: string | undefined, limit: number) => Promise<Row[]>,
    map: (row: Row) => Out,
  ) => paged(fetchPage, (row) => row.id, map, pageSize);

  /* ------------------------------ shared parts ----------------------------- */

  const postColumns = {
    id: posts.id,
    number: posts.number,
    title: posts.title,
    description: posts.description,
    projectId: posts.projectId,
    projectName: projects.name,
    projectSlug: projects.slug,
    workspaceId: projects.organizationId,
    statusId: posts.statusTemplateId,
    statusName: statusTemplates.name,
    statusDisplayName: statusTemplates.displayName,
    source: posts.source,
    sentiment: posts.sentiment,
    aiTags: posts.aiTags,
    duplicateOfId: posts.duplicateOfId,
    themeId: posts.clusterId,
    statusUpdatedAt: posts.statusUpdatedAt,
    shippedAt: posts.shippedAt,
    createdAt: posts.createdAt,
    updatedAt: posts.updatedAt,
  };

  /** Posts matching a condition, with their project and status */
  const postsWhere = <Out>(
    where: SQL | undefined,
    map: (row: PostRow) => Out,
  ) =>
    page(
      (cursor, limit) =>
        db
          .select({
            ...postColumns,
            submitterId: users.id,
            submitterName: users.name,
            submitterUsername: users.username,
            upvotes: sql<number>`(select count(*)::int from ${votes} where ${votes.postId} = ${posts.id} and ${votes.voteType} = 'up')`,
            downvotes: sql<number>`(select count(*)::int from ${votes} where ${votes.postId} = ${posts.id} and ${votes.voteType} = 'down')`,
          })
          .from(posts)
          .innerJoin(projects, eq(posts.projectId, projects.id))
          .innerJoin(users, eq(posts.userId, users.id))
          .leftJoin(
            statusTemplates,
            eq(posts.statusTemplateId, statusTemplates.id),
          )
          .where(and(where, after(posts.id, cursor)))
          .orderBy(asc(posts.id))
          .limit(limit),
      map,
    );

  type PostRow = {
    id: string;
    number: number | null;
    title: string | null;
    description: string | null;
    projectId: string;
    projectName: string;
    projectSlug: string;
    workspaceId: string;
    statusId: string | null;
    statusName: string | null;
    statusDisplayName: string | null;
    source: string | null;
    sentiment: string | null;
    aiTags: unknown;
    duplicateOfId: string | null;
    themeId: string | null;
    statusUpdatedAt: string;
    shippedAt: string | null;
    createdAt: string;
    updatedAt: string;
    submitterId: string;
    submitterName: string;
    submitterUsername: string | null;
    upvotes: number;
    downvotes: number;
  };

  const postRecord = (row: PostRow) => ({
    id: row.id,
    number: row.number,
    title: row.title,
    description: row.description,
    project: {
      id: row.projectId,
      name: row.projectName,
      slug: row.projectSlug,
      workspaceId: row.workspaceId,
    },
    status: row.statusId
      ? {
          id: row.statusId,
          name: row.statusName,
          displayName: row.statusDisplayName,
        }
      : null,
    source: row.source,
    sentiment: row.sentiment,
    aiTags: row.aiTags,
    duplicateOfId: row.duplicateOfId,
    themeId: row.themeId,
    upvotes: row.upvotes,
    downvotes: row.downvotes,
    statusUpdatedAt: isoTimestamp(row.statusUpdatedAt),
    shippedAt: isoTimestamp(row.shippedAt),
    createdAt: isoTimestamp(row.createdAt),
    updatedAt: isoTimestamp(row.updatedAt),
  });

  /** Attachment metadata only: never the file's URL, storage key, or bytes */
  const attachmentsWhere = (where: SQL) =>
    page(
      (cursor, limit) =>
        db
          .select({
            id: attachments.id,
            postId: attachments.postId,
            uploadedById: attachments.userId,
            kind: attachments.kind,
            mimeType: attachments.mimeType,
            fileSize: attachments.fileSize,
            width: attachments.width,
            height: attachments.height,
            createdAt: attachments.createdAt,
          })
          .from(attachments)
          .where(and(where, after(attachments.id, cursor)))
          .orderBy(asc(attachments.id))
          .limit(limit),
      (row) => ({
        id: row.id,
        postId: row.postId,
        uploadedById: row.uploadedById,
        kind: row.kind,
        mimeType: row.mimeType,
        fileSize: row.fileSize,
        width: row.width,
        height: row.height,
        createdAt: isoTimestamp(row.createdAt),
      }),
    );

  const signalsWhere = (where: SQL) =>
    page(
      (cursor, limit) =>
        db
          .select({
            id: signals.id,
            workspaceId: signals.organizationId,
            projectId: signals.projectId,
            authorId: signals.userId,
            source: signals.source,
            type: signals.type,
            rawContent: signals.rawContent,
            sourceMetadata: signals.sourceMetadata,
            status: signals.status,
            postId: signals.postId,
            sentiment: signals.sentiment,
            aiTags: signals.aiTags,
            themeId: signals.clusterId,
            createdAt: signals.createdAt,
            updatedAt: signals.updatedAt,
          })
          .from(signals)
          .where(and(where, after(signals.id, cursor)))
          .orderBy(asc(signals.id))
          .limit(limit),
      (row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        projectId: row.projectId,
        authorId: row.authorId,
        source: row.source,
        type: row.type,
        content: row.rawContent,
        sourceMetadata: row.sourceMetadata,
        status: row.status,
        postId: row.postId,
        sentiment: row.sentiment,
        aiTags: row.aiTags,
        themeId: row.themeId,
        createdAt: isoTimestamp(row.createdAt),
        updatedAt: isoTimestamp(row.updatedAt),
      }),
    );

  const statusChangesWhere = (where: SQL) =>
    page(
      (cursor, limit) =>
        db
          .select({
            id: postStatusChanges.id,
            postId: postStatusChanges.postId,
            toStatusId: postStatusChanges.toStatusTemplateId,
            toStatusName: statusTemplates.name,
            changedById: postStatusChanges.changedById,
            note: postStatusChanges.note,
            createdAt: postStatusChanges.createdAt,
          })
          .from(postStatusChanges)
          .leftJoin(
            statusTemplates,
            eq(postStatusChanges.toStatusTemplateId, statusTemplates.id),
          )
          .where(and(where, after(postStatusChanges.id, cursor)))
          .orderBy(asc(postStatusChanges.id))
          .limit(limit),
      (row) => ({
        postId: row.postId,
        toStatusId: row.toStatusId,
        toStatusName: row.toStatusName,
        changedById: row.changedById,
        note: row.note,
        changedAt: isoTimestamp(row.createdAt),
      }),
    );

  /* --------------------------------- user --------------------------------- */

  const user = subjects.user;

  const userSection = () => {
    if (!user) {
      return {
        profile: null,
        notificationPreferences: null,
        posts: [],
        votes: [],
        comments: [],
        reactions: [],
        attachments: [],
        signals: [],
        statusChanges: [],
        notifications: [],
      };
    }

    return {
      profile: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        createdAt: isoTimestamp(user.createdAt),
        updatedAt: isoTimestamp(user.updatedAt),
      },
      // null means the defaults (every email on): a row is written only once
      // a setting changes
      notificationPreferences: async () => {
        const [row] = await db
          .select({
            postUpdates: notificationPreferences.postUpdates,
            updatedAt: notificationPreferences.updatedAt,
          })
          .from(notificationPreferences)
          .where(eq(notificationPreferences.userId, user.id))
          .limit(1);
        return row
          ? {
              postUpdates: row.postUpdates,
              updatedAt: isoTimestamp(row.updatedAt),
            }
          : null;
      },
      // Feedback they posted, on any board
      posts: postsWhere(eq(posts.userId, user.id), postRecord),
      votes: page(
        (cursor, limit) =>
          db
            .select({
              id: votes.id,
              postId: votes.postId,
              postTitle: posts.title,
              projectName: projects.name,
              voteType: votes.voteType,
              createdAt: votes.createdAt,
              updatedAt: votes.updatedAt,
            })
            .from(votes)
            .innerJoin(posts, eq(votes.postId, posts.id))
            .innerJoin(projects, eq(posts.projectId, projects.id))
            .where(and(eq(votes.userId, user.id), after(votes.id, cursor)))
            .orderBy(asc(votes.id))
            .limit(limit),
        (row) => ({
          postId: row.postId,
          postTitle: row.postTitle,
          projectName: row.projectName,
          voteType: row.voteType,
          createdAt: isoTimestamp(row.createdAt),
          updatedAt: isoTimestamp(row.updatedAt),
        }),
      ),
      comments: page(
        (cursor, limit) =>
          db
            .select({
              id: comments.id,
              postId: comments.postId,
              postTitle: posts.title,
              parentId: comments.parentId,
              message: comments.message,
              createdAt: comments.createdAt,
              updatedAt: comments.updatedAt,
            })
            .from(comments)
            .innerJoin(posts, eq(comments.postId, posts.id))
            .where(
              and(eq(comments.userId, user.id), after(comments.id, cursor)),
            )
            .orderBy(asc(comments.id))
            .limit(limit),
        (row) => ({
          id: row.id,
          postId: row.postId,
          postTitle: row.postTitle,
          parentId: row.parentId,
          message: row.message,
          createdAt: isoTimestamp(row.createdAt),
          updatedAt: isoTimestamp(row.updatedAt),
        }),
      ),
      reactions: page(
        (cursor, limit) =>
          db
            .select()
            .from(reactions)
            .where(
              and(eq(reactions.userId, user.id), after(reactions.id, cursor)),
            )
            .orderBy(asc(reactions.id))
            .limit(limit),
        (row) => ({
          emoji: row.emoji,
          postId: row.postId,
          commentId: row.commentId,
          createdAt: isoTimestamp(row.createdAt),
        }),
      ),
      attachments: attachmentsWhere(eq(attachments.userId, user.id)),
      signals: signalsWhere(eq(signals.userId, user.id)),
      // Status changes they made on posts
      statusChanges: statusChangesWhere(
        eq(postStatusChanges.changedById, user.id),
      ),
      notifications: page(
        (cursor, limit) =>
          db
            .select()
            .from(notifications)
            .where(
              and(
                eq(notifications.userId, user.id),
                after(notifications.id, cursor),
              ),
            )
            .orderBy(asc(notifications.id))
            .limit(limit),
        (row) => ({
          type: row.type,
          actorId: row.actorId,
          postId: row.postId,
          commentId: row.commentId,
          emoji: row.emoji,
          statusName: row.statusName,
          readAt: isoTimestamp(row.readAt),
          createdAt: isoTimestamp(row.createdAt),
        }),
      ),
    };
  };

  /* ------------------------------- workspace ------------------------------ */

  const projectRecord = (project: typeof projects.$inferSelect) => ({
    id: project.id,
    name: project.name,
    slug: project.slug,
    prefix: project.prefix,
    description: project.description,
    isPublic: project.isPublic,
    showRoadmap: project.showRoadmap,
    showChangelog: project.showChangelog,
    createdAt: isoTimestamp(project.createdAt),
    updatedAt: isoTimestamp(project.updatedAt),
    links: page(
      (cursor, limit) =>
        db
          .select()
          .from(projectLinks)
          .where(
            and(
              eq(projectLinks.projectId, project.id),
              after(projectLinks.id, cursor),
            ),
          )
          .orderBy(asc(projectLinks.id))
          .limit(limit),
      (row) => ({ url: row.url, title: row.title, order: row.order }),
    ),
    statusSettings: page(
      (cursor, limit) =>
        db
          .select()
          .from(projectStatusConfigs)
          .where(
            and(
              eq(projectStatusConfigs.projectId, project.id),
              after(projectStatusConfigs.id, cursor),
            ),
          )
          .orderBy(asc(projectStatusConfigs.id))
          .limit(limit),
      (row) => ({
        statusId: row.statusTemplateId,
        customColor: row.customColor,
        customDescription: row.customDescription,
        isEnabled: row.isEnabled,
        isDefault: row.isDefault,
        sortOrder: row.sortOrder,
      }),
    ),
    tags: page(
      (cursor, limit) =>
        db
          .select()
          .from(tags)
          .where(and(eq(tags.projectId, project.id), after(tags.id, cursor)))
          .orderBy(asc(tags.id))
          .limit(limit),
      (row) => ({
        id: row.id,
        name: row.name,
        color: row.color,
        createdAt: isoTimestamp(row.createdAt),
      }),
    ),
    themes: page(
      (cursor, limit) =>
        db
          .select({
            id: signalClusters.id,
            label: signalClusters.label,
            summary: signalClusters.summary,
            memberCount: signalClusters.memberCount,
            createdAt: signalClusters.createdAt,
          })
          .from(signalClusters)
          .where(
            and(
              eq(signalClusters.projectId, project.id),
              after(signalClusters.id, cursor),
            ),
          )
          .orderBy(asc(signalClusters.id))
          .limit(limit),
      (row) => ({
        id: row.id,
        label: row.label,
        summary: row.summary,
        memberCount: row.memberCount,
        createdAt: isoTimestamp(row.createdAt),
      }),
    ),
    posts: postsWhere(eq(posts.projectId, project.id), (row) => ({
      ...postRecord(row),
      // As stored: the person who submitted it
      submitter: {
        id: row.submitterId,
        name: row.submitterName,
        username: row.submitterUsername,
      },
      tagIds: page(
        (cursor, limit) =>
          db
            .select({ id: postTags.id, tagId: postTags.tagId })
            .from(postTags)
            .where(and(eq(postTags.postId, row.id), after(postTags.id, cursor)))
            .orderBy(asc(postTags.id))
            .limit(limit),
        (tag) => tag.tagId,
      ),
      reactionCounts: async () =>
        db
          .select({
            emoji: reactions.emoji,
            count: sql<number>`count(*)::int`,
          })
          .from(reactions)
          .where(eq(reactions.postId, row.id))
          .groupBy(reactions.emoji)
          .orderBy(asc(reactions.emoji)),
      comments: page(
        (cursor, limit) =>
          db
            .select({
              id: comments.id,
              parentId: comments.parentId,
              message: comments.message,
              authorId: users.id,
              authorName: users.name,
              authorUsername: users.username,
              createdAt: comments.createdAt,
              updatedAt: comments.updatedAt,
            })
            .from(comments)
            .innerJoin(users, eq(comments.userId, users.id))
            .where(and(eq(comments.postId, row.id), after(comments.id, cursor)))
            .orderBy(asc(comments.id))
            .limit(limit),
        (comment) => ({
          id: comment.id,
          parentId: comment.parentId,
          message: comment.message,
          author: {
            id: comment.authorId,
            name: comment.authorName,
            username: comment.authorUsername,
          },
          createdAt: isoTimestamp(comment.createdAt),
          updatedAt: isoTimestamp(comment.updatedAt),
        }),
      ),
      statusHistory: statusChangesWhere(eq(postStatusChanges.postId, row.id)),
      attachments: attachmentsWhere(eq(attachments.postId, row.id)),
    })),
  });

  const workspaceSection = () => {
    const workspaceId = subjects.workspaceId;
    if (!workspaceId) return null;

    return {
      workspaceId,
      statuses: page(
        (cursor, limit) =>
          db
            .select()
            .from(statusTemplates)
            .where(
              and(
                eq(statusTemplates.organizationId, workspaceId),
                after(statusTemplates.id, cursor),
              ),
            )
            .orderBy(asc(statusTemplates.id))
            .limit(limit),
        (row) => ({
          id: row.id,
          name: row.name,
          displayName: row.displayName,
          color: row.color,
          description: row.description,
          sortOrder: row.sortOrder,
          showOnRoadmap: row.showOnRoadmap,
          showOnBoard: row.showOnBoard,
          keywordRole: row.keywordRole,
          createdAt: isoTimestamp(row.createdAt),
          updatedAt: isoTimestamp(row.updatedAt),
        }),
      ),
      projects: page(
        (cursor, limit) =>
          db
            .select()
            .from(projects)
            .where(
              and(
                eq(projects.organizationId, workspaceId),
                after(projects.id, cursor),
              ),
            )
            .orderBy(asc(projects.id))
            .limit(limit),
        projectRecord,
      ),
      signals: signalsWhere(eq(signals.organizationId, workspaceId)),
      references: page(
        (cursor, limit) =>
          db
            .select()
            .from(postReferences)
            .where(
              and(
                eq(postReferences.organizationId, workspaceId),
                after(postReferences.id, cursor),
              ),
            )
            .orderBy(asc(postReferences.id))
            .limit(limit),
        (row) => ({
          sourceType: row.sourceType,
          sourceId: row.sourceId,
          targetPostId: row.targetPostId,
          kind: row.refKind,
          keyword: row.keyword,
          firedAt: isoTimestamp(row.firedAt),
          createdAt: isoTimestamp(row.createdAt),
        }),
      ),
    };
  };

  return {
    product: "Backfeed",
    exportedAt: exportedAt.toISOString(),
    user: userSection,
    workspace: workspaceSection,
    notIncluded: BACKFEED_NOT_INCLUDED,
  };
};
