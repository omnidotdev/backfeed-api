import { afterAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";
import { dbPool } from "lib/db/db";
import { wardenSyncQueue } from "lib/db/schema";

import { projectTuples } from "./projectTuples";
import { processQueueRecord, retryDeadRecords } from "./syncQueue";

import type { AuthzProvider } from "@omnidotdev/providers";
import type { TupleKey } from "./types";

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * A queued tuple write is only dropped once Warden accepts it.
 *
 * The provider reports a refused or unreachable Warden as `{ success: false }`
 * rather than throwing, and the retry treated anything that did not throw as
 * delivered, so a failed retry deleted the record and the tuple was lost
 */
describe.skipIf(!DATABASE_URL)(
  "warden sync queue retry (db integration)",
  () => {
    const ids: string[] = [];

    const enqueued = async (
      overrides: Partial<typeof wardenSyncQueue.$inferInsert> = {},
    ) => {
      const [record] = await dbPool
        .insert(wardenSyncQueue)
        .values({
          operation: "write",
          payload: [
            {
              user: `organization:${crypto.randomUUID()}`,
              relation: "organization",
              object: `project:${crypto.randomUUID()}`,
            },
          ],
          attempts: 1,
          maxAttempts: 10,
          nextRetryAt: new Date().toISOString(),
          ...overrides,
        })
        .returning();
      ids.push(record.id);
      return record;
    };

    const current = async (id: string) =>
      (
        await dbPool
          .select()
          .from(wardenSyncQueue)
          .where(eq(wardenSyncQueue.id, id))
      )[0];

    const providerAnswering = (
      answer: { success: true } | { success: false; error: string },
    ) =>
      ({
        checkPermission: async () => true,
        writeTuples: async () => answer,
        deleteTuples: async () => answer,
      }) as unknown as AuthzProvider;

    afterAll(async () => {
      for (const id of ids)
        await dbPool.delete(wardenSyncQueue).where(eq(wardenSyncQueue.id, id));
    });

    test("keeps a record the provider reports as failed, for another retry", async () => {
      const record = await enqueued();

      await processQueueRecord(
        record,
        providerAnswering({ success: false, error: "Warden API returned 503" }),
      );

      const after = await current(record.id);
      expect(after).toBeDefined();
      expect(after?.attempts).toBe(2);
      expect(after?.lastError).toBe("Warden API returned 503");
    });

    /**
     * Backfeed queued `organization#organization@project` tuples, which
     * Warden's model refuses. A replay sends the workspace chain instead, so
     * the queued records can land
     */
    test("replays a legacy project tuple in the workspace shape", async () => {
      const organizationId = crypto.randomUUID();
      const projectId = crypto.randomUUID();
      const record = await enqueued({
        payload: [
          {
            user: `organization:${organizationId}`,
            relation: "organization",
            object: `project:${projectId}`,
          },
        ],
      });
      const sent: TupleKey[][] = [];

      await processQueueRecord(record, {
        checkPermission: async () => true,
        writeTuples: async (tuples: TupleKey[]) => {
          sent.push(tuples);
          return { success: true };
        },
      } as unknown as AuthzProvider);

      expect(sent).toEqual([projectTuples(projectId, organizationId)]);
      expect(await current(record.id)).toBeUndefined();
    });

    test("puts a dead record back on the retry schedule", async () => {
      const dead = await enqueued({
        attempts: 10,
        nextRetryAt: new Date(
          Date.now() + 365 * 24 * 60 * 60 * 1_000,
        ).toISOString(),
      });
      const pending = await enqueued({
        attempts: 3,
        nextRetryAt: new Date(Date.now() + 60_000).toISOString(),
      });

      const revived = await retryDeadRecords();

      expect(revived).toBeGreaterThanOrEqual(1);
      const after = await current(dead.id);
      expect(after?.attempts).toBe(0);
      expect(new Date(after?.nextRetryAt ?? 0).getTime()).toBeLessThanOrEqual(
        Date.now(),
      );
      // A record still on its normal schedule is left alone
      expect((await current(pending.id))?.attempts).toBe(3);
    });

    test("drops a record once the provider accepts it", async () => {
      const record = await enqueued();

      await processQueueRecord(record, providerAnswering({ success: true }));

      expect(await current(record.id)).toBeUndefined();
    });
  },
);
