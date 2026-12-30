/**
 * Feedback intake endpoint (`POST /intake/feedback`), for the embeddable widget
 * and for a product's own feedback form.
 *
 * It answers any origin, since the widget runs on customers' sites. The key
 * travels in a header rather than the URL, and the endpoint never uses cookies.
 * Mount it ahead of the server's CORS plugin, which answers preflights for
 * Backfeed's own origins only.
 */

import { Elysia, t } from "elysia";
import { dbPool } from "lib/db/db";
import { createWindowLimit } from "lib/middleware/windowLimit";

import { findIntakeProject, receiveFeedback } from "./intake";
import { SIGNAL_TYPES } from "./signal";

/** Longest message accepted, in characters */
const MAX_MESSAGE_LENGTH = 5000;

/**
 * Most feedback one project takes in an hour. The key is public, so this bounds
 * how far someone can flood an inbox before the workspace replaces the key
 */
const MAX_PER_PROJECT_PER_HOUR = 300;

const HOUR_MS = 60 * 60 * 1000;

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, x-backfeed-key",
  "access-control-max-age": "86400",
};

/**
 * Create the intake routes
 * @param db - Database
 * @param maxPerHour - Override of the per-project limit, for tests
 */
export const createIntakeRoutes = (
  db: typeof dbPool,
  maxPerHour = MAX_PER_PROJECT_PER_HOUR,
) => {
  const withinLimit = createWindowLimit(maxPerHour, HOUR_MS);

  return new Elysia({ prefix: "/intake" })
    .onRequest(({ request }) => {
      if (
        request.method === "OPTIONS" &&
        new URL(request.url).pathname === "/intake/feedback"
      ) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
    })
    .onTransform(({ set }) => {
      Object.assign(set.headers, CORS_HEADERS);
      delete set.headers["access-control-allow-credentials"];
    })
    .post(
      "/feedback",
      async ({ body, headers, status }) => {
        const project = await findIntakeProject(db, headers["x-backfeed-key"]);
        if (!project) {
          return status(404, { error: "This feedback form is not available" });
        }

        // A field people never see: only a bot fills it in. Answer as usual, so
        // it learns nothing
        if (body.website) return { received: true };

        if (!body.message.trim()) {
          return status(400, { error: "Write a message first" });
        }

        if (!withinLimit(project.id)) {
          return status(429, { error: "Too much feedback right now" });
        }

        await receiveFeedback(db, project, body);
        return { received: true };
      },
      {
        headers: t.Object({
          "x-backfeed-key": t.String({ maxLength: 100 }),
        }),
        body: t.Object({
          message: t.String({ minLength: 1, maxLength: MAX_MESSAGE_LENGTH }),
          type: t.Optional(t.UnionEnum(SIGNAL_TYPES)),
          pageUrl: t.Optional(t.String({ maxLength: 2000 })),
          externalId: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
          website: t.Optional(t.String({ maxLength: 500 })),
        }),
      },
    );
};

export default createIntakeRoutes(dbPool);
