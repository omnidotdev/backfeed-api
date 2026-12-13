import { afterAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";
import { dbPool } from "lib/db/db";
import { wardenSyncQueue } from "lib/db/schema";

import { processQueueRecord } from "./syncQueue";

import type { AuthzProvider } from "@omnidotdev/providers";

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

    const enqueued = async () => {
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

    test("drops a record once the provider accepts it", async () => {
      const record = await enqueued();

      await processQueueRecord(record, providerAnswering({ success: true }));

      expect(await current(record.id)).toBeUndefined();
    });
  },
);
