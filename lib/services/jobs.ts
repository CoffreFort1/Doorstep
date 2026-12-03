import type { Db } from "../db";
import { env } from "../env";

export async function enqueue(db: Db, kind: string, payload: object, delaySeconds = 0) {
  await db.query(
    "insert into jobs(kind, payload, run_after) values ($1, $2, now() + make_interval(secs => $3))",
    [kind, JSON.stringify(payload), delaySeconds]);
}

/** In development (INLINE_JOBS=true) process queued work right away in this process. */
export async function runInlineJobs() {
  if (!env.inlineJobs) return;
  const { drainJobs } = await import("../../worker/processor");
  await drainJobs();
}
