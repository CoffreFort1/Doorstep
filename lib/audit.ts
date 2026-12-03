import type { Db } from "./db";

export interface Ctx { userId: string; ip?: string | null }

// Append-only: triggers reject UPDATE/DELETE/TRUNCATE on the activity table,
// and the app role only has SELECT and INSERT.
export async function log(db: Db, ctx: Ctx, dealId: string | null, action: string,
  targetId: string | null = null, detail: Record<string, unknown> = {}) {
  await db.query(
    "insert into activity(deal_id, user_id, action, target_id, detail, ip) values ($1, $2, $3, $4, $5, $6)",
    [dealId, ctx.userId, action, targetId, JSON.stringify(detail), ctx.ip ?? null]);
}
