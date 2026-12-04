// Background worker: `npm run worker`. Deploy as its own small service
// (Fly.io machine, or swap the loop for Inngest functions).
import "../scripts/load-env";
import { drainJobs, docusignUpkeep } from "./processor";
import { billingUpkeep } from "../lib/billing";
import { adminPool } from "../lib/db";

let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });


console.log("[worker] started");
let lastUpkeep = 0;
while (!stopping) {
  try {
    if (Date.now() - lastUpkeep > 5 * 60_000) {
      lastUpkeep = Date.now();
      await docusignUpkeep();
      await billingUpkeep(); // re-checks subscriptions with Stripe in case a webhook was missed
    }
    const n = await drainJobs();
    if (n === 0) await new Promise((r) => setTimeout(r, 2000));
  } catch (e) {
    console.error("[worker]", (e as Error).message);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
await adminPool().end();
console.log("[worker] stopped");
