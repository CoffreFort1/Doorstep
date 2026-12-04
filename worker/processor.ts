// Background jobs. Runs as a trusted system process on the owner connection
// (it must read every uploaded file to scan and index it).
import { withAdmin, adminPool } from "../lib/db";
import { storage } from "../lib/adapters/storage";
import { scanBuffer } from "../lib/adapters/scanner";
import { sendEmail } from "../lib/adapters/email";
import { extractText } from "../lib/extract";
import { env } from "../lib/env";

interface Job { id: number; kind: string; payload: Record<string, string>; attempts: number }

const EXT: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "text/csv": ".csv", "text/plain": ".txt", "image/png": ".png", "image/jpeg": ".jpg", "image/tiff": ".tif", "image/heic": ".heic",
};

async function claim(): Promise<Job | null> {
  const r = await adminPool().query(
    `update jobs set status = 'running', attempts = attempts + 1, updated_at = now()
     where id = (select id from jobs where status = 'queued' and run_after <= now() order by id for update skip locked limit 1)
     returning id, kind, payload, attempts`);
  return r.rows[0] ?? null;
}

export async function processFile(docId: string) {
  const f = (await adminPool().query("select id, deal_id, name, mime_type, storage_path, scan_status from documents where id = $1", [docId])).rows[0];
  if (!f) return;
  const data = await storage().get(f.storage_path);

  // 1. Virus scan before anyone but the uploader can see the file.
  if (f.scan_status === "pending") {
    const scan = await scanBuffer(data);
    if (scan.status === "pending") throw new Error(scan.detail ?? "Scan not completed");
    await adminPool().query("update documents set scan_status = $2 where id = $1", [docId, scan.status]);
    if (scan.status === "infected") {
      await adminPool().query("update documents set text_status = 'failed', text_error = 'Failed virus check' where id = $1", [docId]);
      return;
    }
  }

  // 2. Read the text (PDF text layer, Word, Excel, OCR for scans and photos) into labelled passages.
  const result = await extractText(data, `document${EXT[f.mime_type] ?? ""}`);
  await withAdmin(async (db) => {
    for (const [i, p] of result.passages.entries()) {
      await db.query(
        "insert into doc_passages(deal_id, document_id, ordinal, label, locator, text) values ($1, $2, $3, $4, $5, $6)",
        [f.deal_id, docId, i, p.label, JSON.stringify(p.locator), p.text.replace(/\u0000/g, "")]);
    }
    await db.query("update documents set text_status = $2, text_error = $3, page_count = $4 where id = $1",
      [docId, result.status, result.error ?? null, result.pageCount ?? null]);
  });
}

/** Email nudges, sent only if the recipient hasn't looked since, and at most hourly per deal. */
async function notify(p: { dealId: string; to: "broker" | "people"; actorId: string; at: string }) {
  const db = adminPool();
  const deal = (await db.query(
    `select d.id, d.address, d.status, d.broker_last_seen_at, b.id as broker_id, b.name as broker_name, b.email as broker_email
     from deals d join users b on b.id = d.broker_id where d.id = $1`, [p.dealId])).rows[0];
  if (!deal || deal.status === "archived") return;
  const actor = (await db.query("select name from users where id = $1", [p.actorId])).rows[0]?.name ?? "Someone";
  const recent = async (who: string) => (await db.query(
    `select 1 from activity where deal_id = $1 and action = 'notify.sent' and target_id = $2 and created_at > now() - interval '1 hour'`,
    [p.dealId, who])).rowCount;
  const record = (who: string) => db.query("insert into activity(deal_id, user_id, action, target_id) values ($1, null, 'notify.sent', $2)", [p.dealId, who]);

  if (p.to === "broker") {
    if (new Date(deal.broker_last_seen_at) > new Date(p.at) || (await recent(deal.broker_id))) return;
    await sendEmail({ to: deal.broker_email, subject: `${actor} updated ${deal.address}`,
      text: `${actor} has new activity on ${deal.address} (a message, document, comment or finished step).\n\nOpen the deal: ${env.appUrl}/broker/deals/${deal.id}` });
    await record(deal.broker_id);
    return;
  }
  const people = (await db.query(
    `select u.id, u.email, u.name, dp.id as deal_person_id from deal_people dp join users u on u.id = dp.user_id
     where dp.deal_id = $1 and dp.removed_at is null and u.disabled_at is null and dp.last_read_at < $2`, [p.dealId, p.at])).rows;
  for (const person of people) {
    if (await recent(person.id)) continue;
    // No document content or message text in email: it stays inside Doorstep.
    await sendEmail({ to: person.email, subject: `${deal.broker_name} has an update on ${deal.address}`,
      text: `Hi ${person.name.split(" ")[0]},\n\n${deal.broker_name} added something new for ${deal.address}. Open your page with the link in your welcome email to see it.\n\nLost the link? Reply to ${deal.broker_name} and ask for a new one.` });
    await record(person.id);
  }
}

export async function runJob(job: Job) {
  switch (job.kind) {
    case "process_file": return processFile(job.payload.fileId);
    case "notify": return notify(job.payload as never);
    case "signature_refresh": { const { refreshRequest } = await import("../lib/services/signing"); await refreshRequest(job.payload.requestId); return; }
    case "billing_seats": { const { syncSeatsJob } = await import("../lib/billing"); await syncSeatsJob(job.payload.firmId); return; }
    default: throw new Error(`Unknown job kind ${job.kind}`);
  }
}

/** Process every job that is ready now. Returns how many ran. */
export async function drainJobs(max = 50): Promise<number> {
  let n = 0;
  for (; n < max; n++) {
    const job = await claim();
    if (!job) break;
    try {
      await runJob(job);
      await adminPool().query("update jobs set status = 'done', updated_at = now() where id = $1", [job.id]);
    } catch (e) {
      const retry = job.attempts < 5;
      await adminPool().query(
        `update jobs set status = $2, last_error = $3, updated_at = now(), run_after = now() + make_interval(secs => $4) where id = $1`,
        [job.id, retry ? "queued" : "failed", String((e as Error).message).slice(0, 500), 30 * 2 ** job.attempts]);
      if (!retry && job.kind === "process_file") {
        await adminPool().query(
          "update documents set text_status = 'failed', text_error = coalesce(text_error, 'Processing failed') where id = $1 and text_status = 'pending'",
          [job.payload.fileId]);
      }
      if (!retry) console.error(`[worker] job ${job.id} (${job.kind}) failed permanently:`, (e as Error).message);
    }
  }
  return n;
}

/**
 * Periodic DocuSign upkeep (every few minutes from the worker loop):
 *  - check envelopes still out for signature, in case a webhook was missed;
 *  - refresh each brokerage's tokens weekly so the connection never lapses (refresh tokens last ~30 days).
 */
export async function docusignUpkeep() {
  const { docusignConfigured, refreshConnection } = await import("../lib/docusign");
  if (!docusignConfigured()) return;
  const db = adminPool();
  await db.query(
    `insert into jobs(kind, payload) select 'signature_refresh', jsonb_build_object('requestId', r.id) from signature_requests r
     where r.status in ('sent', 'delivered') and coalesce(r.last_checked_at, r.created_at) < now() - interval '15 minutes'
       and not exists (select 1 from jobs j where j.kind = 'signature_refresh' and j.status in ('queued', 'running') and j.payload->>'requestId' = r.id::text)`);
  const stale = (await db.query("select firm_id from docusign_connections where expires_at < now() - interval '6 days' and last_error is null")).rows;
  for (const c of stale) await refreshConnection(c.firm_id).catch((e) => console.error("[worker] DocuSign refresh failed:", (e as Error).message));
}
