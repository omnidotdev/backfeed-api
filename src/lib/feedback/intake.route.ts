/**
 * Feedback intake endpoints, for the embeddable widget and for a product's own
 * feedback form:
 *
 * - `POST /intake/feedback` adds feedback to the private inbox
 * - `POST /intake/matches` finds posts on the public board a draft may repeat. A
 *   POST, so the draft stays out of the address and of every access log
 *
 *
 * It answers any origin, since the widget runs on customers' sites. The key
 * travels in a header rather than the URL, and the endpoint never uses cookies.
 * Mount it ahead of the server's CORS plugin, which answers preflights for
 * Backfeed's own origins only.
 */

import { Elysia, t } from "elysia";
import { dbPool } from "lib/db/db";
import { createWindowLimit } from "lib/middleware/windowLimit";

import {
  findIntakeProject,
  findMatches,
  getBoardUrl,
  receiveFeedback,
} from "./intake";
import { SIGNAL_TYPES } from "./signal";

/** Longest message accepted, in characters */
const MAX_MESSAGE_LENGTH = 5000;

/**
 * Most feedback one project takes in an hour. The key is public, so this bounds
 * how far someone can flood an inbox before the workspace replaces the key
 */
const MAX_PER_PROJECT_PER_HOUR = 300;

/** Longest draft compared with the board. A title and a line say enough */
const MAX_DRAFT_LENGTH = 300;

/** Most drafts compared for one project in an hour, since each scans its board */
const MAX_MATCHES_PER_PROJECT_PER_HOUR = 3000;

const HOUR_MS = 60 * 60 * 1000;

const INTAKE_PATHS = ["/intake/feedback", "/intake/matches"];

const intakeHeaders = t.Object({
  "x-backfeed-key": t.String({ maxLength: 100 }),
});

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
  const withinMatchLimit = createWindowLimit(
    MAX_MATCHES_PER_PROJECT_PER_HOUR,
    HOUR_MS,
  );

  return new Elysia({ prefix: "/intake" })
    .onRequest(({ request }) => {
      if (
        request.method === "OPTIONS" &&
        INTAKE_PATHS.includes(new URL(request.url).pathname)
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
        return { received: true, boardUrl: await getBoardUrl(project) };
      },
      {
        headers: intakeHeaders,
        body: t.Object({
          message: t.String({ minLength: 1, maxLength: MAX_MESSAGE_LENGTH }),
          type: t.Optional(t.UnionEnum(SIGNAL_TYPES)),
          pageUrl: t.Optional(t.String({ maxLength: 2000 })),
          externalId: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
          website: t.Optional(t.String({ maxLength: 500 })),
        }),
      },
    )
    .post(
      "/matches",
      async ({ body, headers, status }) => {
        const project = await findIntakeProject(db, headers["x-backfeed-key"]);
        if (!project) {
          return status(404, { error: "This feedback form is not available" });
        }

        // Matches only help, so past the limit there are simply none
        if (!withinMatchLimit(project.id)) return { matches: [] };

        return {
          matches: await findMatches(
            db,
            project,
            body.draft.slice(0, MAX_DRAFT_LENGTH),
          ),
        };
      },
      {
        headers: intakeHeaders,
        body: t.Object({
          draft: t.String({ minLength: 1, maxLength: MAX_MESSAGE_LENGTH }),
        }),
      },
    );
};

export default createIntakeRoutes(dbPool);
