/**
 * Put dead Warden sync queue records back on the retry schedule.
 *
 * A record is dead once it exhausts its attempts. Run this after fixing what
 * made the writes fail; the running server's poller then replays the records.
 *
 * Usage: bun authz:retry-dead
 */

import { retryDeadRecords } from "lib/authz/syncQueue";
import { pgPool } from "lib/db/pool";

const revived = await retryDeadRecords();

console.info(`[authz:retry-dead] Requeued ${revived} dead record(s)`);

await pgPool.end();
