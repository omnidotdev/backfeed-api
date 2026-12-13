import { createHash, timingSafeEqual } from "node:crypto";

import { Elysia } from "elysia";
import { dbPool } from "lib/db/db";
import { projects } from "lib/db/schema";

interface TupleKey {
  user: string;
  relation: string;
  object: string;
}

/**
 * Export all authorization tuples from Backfeed's source of truth.
 * Used by warden-api to rebuild OpenFGA tuples.
 *
 * Note: Member tuples (user→organization relationships) are NOT exported here.
 * Those are managed by IDP (Gatekeeper), which is the source of truth for
 * organization membership. This endpoint only exports Backfeed-specific resource
 * relationships (organization→project).
 *
 * Authorization model:
 * - organization:X has 'organization' relation on project:Y
 * - No intermediate workspace - projects belong directly to organizations
 */
async function exportAllTuples(): Promise<TupleKey[]> {
  const tuples: TupleKey[] = [];

  // Project-organization relationships (project table)
  // organization:X has 'organization' relation on project:Y
  const allProjects = await dbPool.select().from(projects);
  for (const p of allProjects) {
    tuples.push({
      user: `organization:${p.organizationId}`,
      relation: "organization",
      object: `project:${p.id}`,
    });
  }

  return tuples;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/**
 * Whether the caller presented the configured service key. Fails closed: no
 * configured key refuses everyone. Compares fixed-length digests in constant
 * time, so neither the key's length nor how much of it matched leaks
 * @param presented - The request's `x-service-key` header
 * @param configured - `AUTHZ_SERVICE_KEY`
 */
const hasServiceKey = (
  presented: string | undefined,
  configured: string | undefined,
): boolean => {
  const expected = configured?.trim();
  if (!expected || !presented) return false;

  return timingSafeEqual(sha256(presented), sha256(expected));
};

/**
 * Authorization routes for tuple export, for Warden tuple rebuilds and
 * operators. The export lists every project and the workspace that owns it,
 * private ones included, so it takes the service key Backfeed and Warden
 * share (`AUTHZ_SERVICE_KEY`, sent as `x-service-key`, as Backfeed sends it to
 * Warden), and refuses everyone when none is configured
 * @param options.serviceKey - `AUTHZ_SERVICE_KEY`
 * @param options.exportTuples - The tuple source, defaulting to the database
 */
export const createAuthzRoutes = ({
  serviceKey,
  exportTuples = exportAllTuples,
}: {
  serviceKey: string | undefined;
  exportTuples?: () => Promise<TupleKey[]>;
}) =>
  new Elysia({ prefix: "/authz" }).get("/tuples", async ({ headers, set }) => {
    if (!hasServiceKey(headers["x-service-key"], serviceKey)) {
      set.status = 401;
      return { error: "Unauthorized" };
    }

    const tuples = await exportTuples();

    return {
      tuples,
      count: tuples.length,
      exportedAt: new Date().toISOString(),
    };
  });
