import type { Db } from "../db";
import { enqueue } from "./jobs";

/**
 * Schedules an email nudge a few minutes from now. The worker only sends it
 * if the recipient hasn't looked at the deal since, and at most once an hour.
 *   "broker": the client side did something (message, upload, comment, ticked an item)
 *   "people": the broker shared something new (message, document)
 */
export async function notifyLater(db: Db, dealId: string, to: "broker" | "people", actorId: string) {
  await enqueue(db, "notify", { dealId, to, actorId, at: new Date().toISOString() }, 180);
}
