/**
 * Database Client Configuration
 *
 * This file initializes the Drizzle ORM client with a PostgreSQL connection pool.
 * The connection string is read from the DATABASE_URL environment variable.
 *
 * Connection pooling ensures efficient database connection management across
 * multiple concurrent requests in production environments.
 */

import { env } from "@/lib/env";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

function createPool() {
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 20,
    // Keep connections open through a pause: opening one took 40 to 120 ms in
    // prod, and a page needs several. Two always stay open; the others close
    // after 10 minutes unused.
    min: 2,
    idleTimeoutMillis: 10 * 60_000,
    // A connection idle that long can be dropped by the network without a
    // word; TCP keepalive finds that out, so a query does not hang on it.
    keepAlive: true,
    keepAliveInitialDelayMillis: 60_000,
    // Idle connections do not keep a script alive that never calls pool.end().
    allowExitOnIdle: true,
    connectionTimeoutMillis: 5000,
  });

  // An idle connection can break (database restart or failover). The pool drops
  // it and emits "error"; without a listener Node would end the process.
  pool.on("error", (e) => {
    console.error("[db] idle connection failed", e.message);
  });
  return pool;
}

// Dev reloads this module on every edit. Each new pool would keep its two
// connections open for good, so outside production one pool is kept across
// reloads.
const globalForDb = globalThis as unknown as { lelPool?: Pool };
export const pool = globalForDb.lelPool ?? createPool();
if (env.NODE_ENV !== "production") globalForDb.lelPool = pool;

// Initialize Drizzle ORM with schema for relational queries
export const db = drizzle({ client: pool, schema });
