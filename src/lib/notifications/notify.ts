/**
 * Status-change email notifications.
 *
 * When a post's status changes, email the people with a stake in it (reporters
 * and upvoters) so the feedback loop closes. Best-effort: failures are logged,
 * never thrown, and the whole thing no-ops when notifications are unconfigured
 * (the provider is the noop sender).
 */

import { desc, eq } from "drizzle-orm";
import appConfig from "lib/config/app.config";
import { postStatusChanges, posts } from "lib/db/schema";
import { getOrgSlug } from "lib/idp/orgSlug";
import { getStatusChangeRecipients } from "lib/notifications/recipients";

import type { NotificationProvider } from "@omnidotdev/providers";
import type { dbPool } from "lib/db/db";
import type { MembershipCheck } from "lib/notifications/audience";

type Db = typeof dbPool;

interface StatusChangeEmail {
  /** Post key (e.g. `API-42`) or `#42` when the project has no prefix. */
  key: string;
  title: string;
  statusName: string;
  note: string | null;
  /** Link to the post, or null when it cannot be built */
  postUrl?: string | null;
  /** Link to the recipient's notification settings, or null */
  settingsUrl?: string | null;
}

/**
 * Build the subject + plain-text body for a status-change email. The body is
 * the text part as sent, so every link is written out in full
 */
export const buildStatusChangeEmail = ({
  key,
  title,
  statusName,
  note,
  postUrl,
  settingsUrl,
}: StatusChangeEmail): { subject: string; body: string } => {
  const subject = `${key} is now ${statusName}: ${title}`;
  const lines = [
    `"${title}" (${key}) moved to ${statusName}.`,
    ...(note ? ["", note] : []),
    ...(postUrl ? ["", `View it: ${postUrl}`] : []),
    "",
    "You're getting this because you reported or upvoted this feedback.",
    ...(settingsUrl
      ? [
          `To stop these emails, turn off status updates in your account settings: ${settingsUrl}`,
        ]
      : []),
  ];
  return { subject, body: lines.join("\n") };
};

/** The app's public origin, without a trailing slash */
const appBaseUrl = appConfig.url.replace(/\/+$/, "");

/**
 * Deep link to a post, mirroring the app route
 * `/@{workspaceSlug}/{projectSlug}/{PREFIX}-{number}` (a project without a
 * prefix takes the bare number). Null without a workspace slug
 */
export const buildPostUrl = ({
  workspaceSlug,
  projectSlug,
  prefix,
  number,
}: {
  workspaceSlug: string | null;
  projectSlug: string;
  prefix: string | null;
  number: number;
}): string | null => {
  if (!workspaceSlug) return null;

  const key = prefix
    ? `${encodeURIComponent(prefix)}-${number}`
    : String(number);

  return `${appBaseUrl}/@${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(projectSlug)}/${key}`;
};

/** The recipient's account settings, where status-update emails turn off */
export const buildSettingsUrl = (identityProviderId: string): string =>
  `${appBaseUrl}/profile/${encodeURIComponent(identityProviderId)}/account`;

/**
 * Notify a post's stakeholders that its status changed. Resolves recipients
 * (only those who may still read the post), builds the email from the post's
 * current status + latest note, and sends one message per recipient. Returns
 * how many were sent (0 when nothing to do).
 */
export const notifyStatusChange = async (
  db: Db,
  notifications: NotificationProvider,
  postId: string,
  actorId: string | null,
  resolveWorkspaceSlug: (
    organizationId: string,
  ) => Promise<string | null> = getOrgSlug,
  isMember?: MembershipCheck,
): Promise<number> => {
  const post = await db.query.posts.findFirst({
    where: eq(posts.id, postId),
    columns: { title: true, number: true },
    with: {
      project: { columns: { prefix: true, slug: true, organizationId: true } },
      statusTemplate: { columns: { displayName: true } },
    },
  });

  // nothing to announce without a title + a status to announce
  if (!post?.title || !post.statusTemplate?.displayName) return 0;

  const recipients = await getStatusChangeRecipients(
    db,
    postId,
    actorId,
    isMember,
  );
  if (recipients.length === 0) return 0;

  const lastChange = await db.query.postStatusChanges.findFirst({
    where: eq(postStatusChanges.postId, postId),
    orderBy: desc(postStatusChanges.createdAt),
    columns: { note: true },
  });

  const key = post.project?.prefix
    ? `${post.project.prefix}-${post.number}`
    : `#${post.number}`;

  // bound here: the narrowing above does not reach into the send callback
  const title = post.title;
  const statusName = post.statusTemplate.displayName;
  const workspaceSlug = post.project
    ? await resolveWorkspaceSlug(post.project.organizationId).catch(() => null)
    : null;
  const postUrl =
    post.project && post.number != null
      ? buildPostUrl({
          workspaceSlug,
          projectSlug: post.project.slug,
          prefix: post.project.prefix,
          number: post.number,
        })
      : null;

  const results = await Promise.allSettled(
    recipients.map((recipient) => {
      const { subject, body } = buildStatusChangeEmail({
        key,
        title,
        statusName,
        note: lastChange?.note ?? null,
        postUrl,
        settingsUrl: buildSettingsUrl(recipient.identityProviderId),
      });

      return notifications.sendEmail({
        to: recipient.email,
        subject,
        body,
        html: false,
      });
    }),
  );

  return results.filter(
    (result) => result.status === "fulfilled" && result.value.success,
  ).length;
};
