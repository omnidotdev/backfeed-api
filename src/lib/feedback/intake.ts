/**
 * Feedback intake: the write path behind the embeddable widget and the intake
 * endpoint.
 *
 * A project's intake key is publishable, since the widget carries it in a page's
 * source. It lets its holder add pending signals to the project's private inbox
 * and nothing else: it reads nothing, and nothing it adds reaches the board
 * until someone in the workspace promotes it.
 */

import { randomBytes } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import appConfig from "lib/config/app.config";
import { projects, signals } from "lib/db/schema";
import { getOrgSlug } from "lib/idp/orgSlug";
import { moderateText } from "lib/moderation";
import { buildPostUrl } from "lib/notifications/notify";

import { findSimilarPosts } from "./dedupe";
import { ingestSignal } from "./promote";

import type { dbPool } from "lib/db/db";
import type { SignalType } from "./signal";

type Db = typeof dbPool;

/** Marks a Backfeed intake key, so one found elsewhere is recognizable */
const INTAKE_KEY_PREFIX = "bfk_";

const createIntakeKey = (): string =>
  `${INTAKE_KEY_PREFIX}${randomBytes(24).toString("base64url")}`;

/** Turn intake on for a project, or replace its key. The old key stops working */
export const rotateIntakeKey = async (
  db: Db,
  projectId: string,
): Promise<string> => {
  const intakeKey = createIntakeKey();
  await db
    .update(projects)
    .set({ intakeKey })
    .where(eq(projects.id, projectId));
  return intakeKey;
};

/** Turn intake off for a project. Feedback already received stays */
export const removeIntakeKey = async (
  db: Db,
  projectId: string,
): Promise<void> => {
  await db
    .update(projects)
    .set({ intakeKey: null })
    .where(eq(projects.id, projectId));
};

/** Find the project an intake key belongs to */
export const findIntakeProject = async (db: Db, key: string) => {
  if (!key.startsWith(INTAKE_KEY_PREFIX)) return null;

  const [project] = await db
    .select({
      id: projects.id,
      organizationId: projects.organizationId,
      slug: projects.slug,
      prefix: projects.prefix,
      isPublic: projects.isPublic,
    })
    .from(projects)
    .where(eq(projects.intakeKey, key));

  return project ?? null;
};

/**
 * Keep a page address without its query string and fragment, which can carry
 * tokens and personal details
 */
export const cleanPageUrl = (value?: string | null): string | null => {
  if (!value) return null;

  try {
    const { origin, pathname, protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:"
      ? `${origin}${pathname}`
      : null;
  } catch {
    return null;
  }
};

type IntakeProject = NonNullable<Awaited<ReturnType<typeof findIntakeProject>>>;

/**
 * Address of the project's board, where whoever sent feedback can vote. Null for
 * a private project, whose board they could not open
 */
export const getBoardUrl = async (
  project: IntakeProject,
): Promise<string | null> => {
  if (!project.isPublic) return null;

  const workspaceSlug = await getOrgSlug(project.organizationId);
  if (!workspaceSlug) return null;

  return `${appConfig.url.replace(/\/+$/, "")}/@${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(project.slug)}`;
};

/** How close a post has to be before the widget offers it as the same idea */
const MATCH_THRESHOLD = 0.25;

/** Most posts the widget offers for one draft */
const MAX_MATCHES = 3;

/**
 * Posts already on a public board that a draft may repeat, so its writer can
 * vote on one instead. Compared by text alone: the key is public, so a model
 * call here would let anyone spend the workspace's AI allowance
 */
export const findMatches = async (
  db: Db,
  project: IntakeProject,
  draft: string,
) => {
  if (!project.isPublic) return [];

  const workspaceSlug = await getOrgSlug(project.organizationId);
  if (!workspaceSlug) return [];

  const similar = await findSimilarPosts(db, project.id, draft, MAX_MATCHES);

  return similar.flatMap(({ number, score, status, title }) => {
    if (score < MATCH_THRESHOLD || !title || number == null) return [];

    const url = buildPostUrl({
      workspaceSlug,
      projectSlug: project.slug,
      prefix: project.prefix,
      number,
    });
    return url ? [{ title, status: status?.displayName ?? null, url }] : [];
  });
};

/** Feedback as the intake endpoint receives it */
interface IntakeFeedback {
  message: string;
  type?: SignalType;
  /** Page the feedback was sent from */
  pageUrl?: string;
  /** Sender's own id for this feedback, so a retry is not stored twice */
  externalId?: string;
}

/**
 * Store feedback as a pending signal. It is not embedded: the key is public, so
 * embedding here would let anyone spend the workspace's AI allowance
 * @returns Whether it was stored (false for an `externalId` already seen)
 */
export const receiveFeedback = async (
  db: Db,
  project: { id: string; organizationId: string },
  feedback: IntakeFeedback,
): Promise<boolean> => {
  const { externalId } = feedback;

  if (externalId) {
    const [seen] = await db
      .select({ id: signals.id })
      .from(signals)
      .where(
        and(
          eq(signals.projectId, project.id),
          sql`${signals.sourceMetadata}->>'externalId' = ${externalId}`,
        ),
      )
      .limit(1);
    if (seen) return false;
  }

  const pageUrl = cleanPageUrl(feedback.pageUrl);
  const message = feedback.message.trim();
  // Marked rather than refused: an angry message can still be a real problem,
  // and only the workspace sees it. The board refuses it on the way in
  const { flagged } = await moderateText(message);

  await ingestSignal(db, {
    organizationId: project.organizationId,
    projectId: project.id,
    source: "widget",
    type: feedback.type,
    rawContent: message,
    sourceMetadata: {
      ...(pageUrl && { pageUrl }),
      ...(externalId && { externalId }),
      ...(flagged && { flagged }),
    },
  });

  return true;
};

/** Move a signal between two statuses, only while it is still in the first */
const moveSignal = async (
  db: Db,
  signalId: string,
  from: "pending" | "rejected",
  to: "pending" | "rejected",
): Promise<boolean> => {
  const moved = await db
    .update(signals)
    .set({ status: to })
    .where(and(eq(signals.id, signalId), eq(signals.status, from)))
    .returning({ id: signals.id });
  return moved.length > 0;
};

/** Take a pending signal out of the inbox without putting it on the board */
export const dismissSignal = (db: Db, signalId: string): Promise<boolean> =>
  moveSignal(db, signalId, "pending", "rejected");

/** Put a dismissed signal back in the inbox */
export const restoreSignal = (db: Db, signalId: string): Promise<boolean> =>
  moveSignal(db, signalId, "rejected", "pending");
