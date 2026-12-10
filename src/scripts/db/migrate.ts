/**
 * @file Run database migrations on boot via the shared resilient runner.
 *
 * Uses `@omnidotdev/providers/db` `runMigrations`, which sets a 10s
 * `lock_timeout` (so a blocked migration fails fast instead of wedging reads)
 * and self-heals migration tracker drift (reconciles already-applied
 * migrations instead of hard-failing on a re-applied non-idempotent statement
 * such as `CREATE POLICY ... already exists`).
 */

import { runMigrations } from "@omnidotdev/providers/db";
import { Pool } from "pg";

/**
 * Ensure the extensions the feedback brain schema needs (vector columns and
 * the lexical fallback) exist before migrations run, so a fresh database (CI,
 * a rebuilt cluster) migrates. `IF NOT EXISTS` is a privilege-free no-op once
 * installed, so a failure means the extension is genuinely missing: pgvector
 * is not a trusted extension, so the database image must include it and the
 * connecting role must be allowed to create it
 */
const ensureExtensions = async (): Promise<void> => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    for (const name of ["pg_trgm", "vector"]) {
      await pool.query(`CREATE EXTENSION IF NOT EXISTS ${name}`);
    }
  } finally {
    await pool.end();
  }
};

try {
  await ensureExtensions();
  await runMigrations();
} catch (err) {
  console.error("[Migrate] Migration failed:", err);
  process.exit(1);
}
