// Node-only graceful shutdown. Imported dynamically from instrumentation.ts
// when NEXT_RUNTIME === "nodejs" so the Edge Runtime build never sees these
// `process.once` calls (which Edge flags as unsupported).

let registered = false;
let shuttingDown = false;
type Loop = NonNullable<Parameters<typeof clearInterval>[0]>;
const loops = new Set<Loop>();

/**
 * A background loop that uses the database. It stops before the pool ends:
 * a run after that fails with "Cannot use a pool after calling end on the
 * pool", which logged an error on every deploy.
 */
export function stopOnShutdown<T extends Loop | null>(id: T): T {
  if (id) loops.add(id);
  return id;
}

export async function runShutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const id of loops) clearInterval(id);
  loops.clear();
  console.log(`[shutdown] received ${signal}, draining DB pool`);
  try {
    const { pool } = await import("@/db");
    await pool.end();
    console.log("[shutdown] pool drained");
  } catch (err) {
    console.error("[shutdown] failed to drain pool", err);
  }
}

export async function registerShutdown() {
  if (registered) return;
  registered = true;
  process.once("SIGTERM", () => void runShutdown("SIGTERM"));
  process.once("SIGINT", () => void runShutdown("SIGINT"));
}
