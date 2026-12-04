// DocuSign signing inside Doorstep.
//
//  1. An owner/admin connects the brokerage's DocuSign account once (OAuth).
//  2. An agent picks a document and the signers (the client, and optionally
//     helpers), and Doorstep creates a draft envelope in DocuSign.
//  3. DocuSign's own screen opens so the agent can place signature fields and press Send.
//  4. Signers sign from their Doorstep page (embedded signing, so no separate DocuSign email).
//  5. When DocuSign reports the envelope complete (webhook, return from signing, or a
//     periodic check), the signed PDF is filed under "Signed" and the step is ticked.
//
// Doorstep never trusts the webhook body or the ?event= on return links: it always
// asks DocuSign for the envelope's real status before changing anything.
import crypto from "node:crypto";
import { withUser, withAdmin } from "../db";
import { log, type Ctx } from "../audit";
import { env } from "../env";
import { randomToken, sha256, signToken, verifyToken } from "../crypto";
import { storage } from "../adapters/storage";
import * as ds from "../docusign";
import { badRequest, forbidden, notFound, HttpError } from "../errors";
import { access, isUuid } from "./access";
import { enqueue } from "./jobs";
import { notifyLater } from "./notify";

const EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

async function brokerFirm(ctx: Ctx) {
  return withUser(ctx.userId, async (db) => {
    const u = (await db.query("select firm_id, firm_role, email from users where id = $1 and role = 'broker'", [ctx.userId])).rows[0];
    if (!u) throw forbidden();
    return u as { firm_id: string; firm_role: string; email: string };
  });
}

// --- Connecting the brokerage's DocuSign account ---------------------------------
export async function connectionStatus(ctx: Ctx) {
  const u = await brokerFirm(ctx);
  const c = await withAdmin(async (db) => (await db.query(
    "select account_name, connected_by_email, connected_at, last_error from docusign_connections where firm_id = $1", [u.firm_id])).rows[0]);
  return {
    available: ds.docusignConfigured(), environment: env.docusignEnv,
    connected: !!c, accountName: c?.account_name ?? null, connectedBy: c?.connected_by_email ?? null, connectedAt: c?.connected_at ?? null,
    needsReconnect: !!c?.last_error, canManage: ["owner", "admin"].includes(u.firm_role),
  };
}

export async function connectStart(ctx: Ctx) {
  const u = await brokerFirm(ctx);
  if (!["owner", "admin"].includes(u.firm_role)) throw forbidden("Only the brokerage owner or an admin can connect DocuSign");
  if (!ds.docusignConfigured()) throw new HttpError(503, "DocuSign isn't set up on this server yet");
  return { url: ds.authorizeUrl(signToken({ u: ctx.userId, f: u.firm_id, n: randomToken(8) }, 600)) };
}

export async function connectCallback(ctx: Ctx, code: string, state: string) {
  const st = verifyToken<{ u: string; f: string }>(state ?? "");
  if (!st || st.u !== ctx.userId) throw forbidden("This DocuSign sign-in link expired or belongs to someone else. Start again.");
  const u = await brokerFirm(ctx);
  if (u.firm_id !== st.f || !["owner", "admin"].includes(u.firm_role)) throw forbidden();
  const tokens = await ds.exchangeCode(code);
  const info = await ds.userInfo(tokens.access_token);
  const acct = info.accounts.find((a) => a.is_default) ?? info.accounts[0];
  if (!acct) throw new HttpError(502, "This DocuSign login has no account");
  await ds.saveConnection(u.firm_id, ctx.userId, info.email, tokens, acct);
  await withUser(ctx.userId, (db) => log(db, ctx, null, "docusign.connect", null, { account: acct.account_name }));
}

export async function disconnect(ctx: Ctx) {
  const u = await brokerFirm(ctx);
  if (!["owner", "admin"].includes(u.firm_role)) throw forbidden("Only the brokerage owner or an admin can disconnect DocuSign");
  await withAdmin((db) => db.query("delete from docusign_connections where firm_id = $1", [u.firm_id]));
  await withUser(ctx.userId, (db) => log(db, ctx, null, "docusign.disconnect", null));
}

// --- Sending for signature ---------------------------------------------------------
export async function createRequest(ctx: Ctx, documentId: string, input: { signerIds: string[]; itemId?: string | null }) {
  if (!isUuid(documentId)) throw notFound("Document not found");
  const signerIds = Array.from(new Set(input.signerIds ?? [])).filter(isUuid);
  if (!signerIds.length) throw badRequest("Choose who needs to sign");

  const prep = await withUser(ctx.userId, async (db) => {
    const doc = (await db.query("select id, deal_id, name, section, mime_type, storage_path, scan_status from documents where id = $1 and replaced_by is null", [documentId])).rows[0];
    if (!doc) throw notFound("Document not found");
    const a = await access(db, ctx, doc.deal_id, { broker: true, act: true });
    if (doc.section === "private") throw badRequest("Move this document out of Private before sending it for signature");
    if (doc.scan_status !== "clean") throw badRequest("Wait for the virus check to finish first");
    if (!EXT[doc.mime_type]) throw badRequest("DocuSign signing works with PDF, Word and Excel files");
    const signers = (await db.query(
      `select dp.id, dp.role, dp.can_act, u.email, u.name from deal_people dp join users u on u.id = dp.user_id
       where dp.deal_id = $1 and dp.id = any($2::uuid[]) and dp.removed_at is null`, [doc.deal_id, signerIds])).rows;
    if (signers.length !== signerIds.length) throw badRequest("Every signer must be a client or helper on this deal");
    let itemId: string | null = null;
    if (input.itemId && isUuid(input.itemId)) {
      const it = (await db.query("select id from checklist_items where id = $1 and deal_id = $2 and deleted_at is null", [input.itemId, doc.deal_id])).rows[0];
      itemId = it?.id ?? null;
    }
    const token = randomToken();
    const req = (await db.query(
      `insert into signature_requests(deal_id, document_id, item_id, webhook_token_hash, created_by) values ($1, $2, $3, $4, $5) returning id`,
      [doc.deal_id, documentId, itemId, sha256(token), ctx.userId])).rows[0];
    // Client signs first, then helpers in the order chosen.
    const ordered = [...signers].sort((x, y) => (x.role === "client" ? -1 : y.role === "client" ? 1 : 0));
    for (const [i, s] of ordered.entries()) {
      await db.query("insert into signature_signers(request_id, deal_person_id, deal_id, recipient_id, routing_order) values ($1, $2, $3, $4, $5)",
        [req.id, s.id, doc.deal_id, String(i + 1), i + 1]);
    }
    await log(db, ctx, doc.deal_id, "sign.draft", documentId, { document: doc.name, signers: ordered.map((s) => s.name) });
    return { doc, deal: a.deal, requestId: req.id as string, token, signers: ordered };
  });

  try {
    const bytes = await storage().get(prep.doc.storage_path);
    const webhookUrl = env.appUrl.startsWith("https://") ? `${env.appUrl}/api/docusign/webhook/${prep.requestId}/${prep.token}` : null;
    const env1 = await ds.createDraft(prep.deal.firm_id, {
      subject: `Please sign: ${prep.doc.name}`, documentName: prep.doc.name, fileExtension: EXT[prep.doc.mime_type], bytes, webhookUrl,
      signers: prep.signers.map((s, i) => ({ email: s.email, name: s.name, recipientId: String(i + 1), routingOrder: i + 1, clientUserId: s.id })),
    });
    await withAdmin((db) => db.query("update signature_requests set envelope_id = $2 where id = $1", [prep.requestId, env1.envelopeId]));
    const url = await ds.senderViewUrl(prep.deal.firm_id, env1.envelopeId, `${env.appUrl}/api/docusign/sent/${prep.requestId}`);
    return { requestId: prep.requestId, url };
  } catch (e) {
    await withAdmin((db) => db.query("update signature_requests set status = 'failed', last_error = $2 where id = $1", [prep.requestId, String((e as Error).message).slice(0, 300)]));
    throw e;
  }
}

async function requestRow(id: string) {
  if (!isUuid(id)) throw notFound("Signature request not found");
  const r = await withAdmin(async (db) => (await db.query(
    `select r.*, d.firm_id, d.broker_id, f.name as document_name from signature_requests r join deals d on d.id = r.deal_id
     join documents f on f.id = r.document_id where r.id = $1`, [id])).rows[0]);
  if (!r) throw notFound("Signature request not found");
  return r;
}

/** Reopen DocuSign's field-placing screen for a draft the agent didn't finish. */
export async function reopenSender(ctx: Ctx, requestId: string) {
  const r = await requestRow(requestId);
  await withUser(ctx.userId, (db) => access(db, ctx, r.deal_id, { broker: true, act: true }));
  if (r.status !== "draft" || !r.envelope_id) throw badRequest("This request has already been sent");
  return { url: await ds.senderViewUrl(r.firm_id, r.envelope_id, `${env.appUrl}/api/docusign/sent/${requestId}`) };
}

export async function cancelRequest(ctx: Ctx, requestId: string) {
  const r = await requestRow(requestId);
  await withUser(ctx.userId, (db) => access(db, ctx, r.deal_id, { broker: true }));
  if (["completed", "voided", "failed"].includes(r.status)) throw badRequest("This request can't be cancelled");
  if (r.envelope_id) await ds.voidEnvelope(r.firm_id, r.envelope_id, "Cancelled by the agent in Doorstep").catch(() => {});
  await withAdmin((db) => db.query("update signature_requests set status = 'voided' where id = $1", [requestId]));
  await withUser(ctx.userId, (db) => log(db, ctx, r.deal_id, "sign.voided", r.document_id, { document: r.document_name }));
}

/** Embedded signing for a client or helper: returns a 5-minute DocuSign URL. */
export async function signingUrl(ctx: Ctx, requestId: string) {
  const r = await requestRow(requestId);
  const me = await withUser(ctx.userId, async (db) => {
    await access(db, ctx, r.deal_id);
    return (await db.query(
      `select s.recipient_id, s.status, s.routing_order, dp.id as deal_person_id, u.email, u.name
       from signature_signers s join deal_people dp on dp.id = s.deal_person_id join users u on u.id = dp.user_id
       where s.request_id = $1 and dp.user_id = $2 and dp.removed_at is null`, [requestId, ctx.userId])).rows[0];
  });
  if (!me) throw forbidden("You're not a signer on this document");
  if (!["sent", "delivered"].includes(r.status)) throw badRequest(r.status === "draft" ? "Your agent hasn't sent this for signing yet" : "This document is no longer waiting for signatures");
  if (me.status !== "pending") throw badRequest("You've already signed this");
  const url = await ds.recipientViewUrl(r.firm_id, r.envelope_id, {
    email: me.email, userName: me.name, clientUserId: me.deal_person_id, recipientId: me.recipient_id,
    returnUrl: `${env.appUrl}/api/docusign/signed/${requestId}`,
  });
  await withUser(ctx.userId, (db) => log(db, ctx, r.deal_id, "sign.view", r.document_id, { document: r.document_name }));
  return { url, dealId: r.deal_id as string };
}

/** Verifies a webhook call by its secret token, then schedules a status check (the body itself is ignored). */
export async function webhook(requestId: string, token: string) {
  if (!isUuid(requestId) || typeof token !== "string") throw notFound();
  const ok = await withAdmin(async (db) => {
    const r = (await db.query("select webhook_token_hash from signature_requests where id = $1", [requestId])).rows[0];
    if (!r) return false;
    const a = Buffer.from(r.webhook_token_hash), b = Buffer.from(sha256(token));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    await enqueue(db, "signature_refresh", { requestId });
    return true;
  });
  if (!ok) throw notFound();
}

/**
 * Asks DocuSign for the envelope's real status and brings Doorstep up to date.
 * Runs from the worker (webhook, periodic check) and after a signer or agent returns.
 */
export async function refreshRequest(requestId: string) {
  const r = await requestRow(requestId);
  if (!r.envelope_id || ["completed", "voided", "failed"].includes(r.status)) return r.status as string;
  const e = await ds.getEnvelope(r.firm_id, r.envelope_id);
  const recips = await ds.getRecipients(r.firm_id, r.envelope_id);
  const map: Record<string, string> = { created: "draft", sent: "sent", delivered: "delivered", signed: "delivered", completed: "completed", declined: "declined", voided: "voided" };
  const status = map[e.status] ?? r.status;

  await withAdmin(async (db) => {
    for (const s of recips.signers ?? []) {
      const st = s.status === "completed" ? "signed" : s.status === "declined" ? "declined" : "pending";
      await db.query("update signature_signers set status = $3, signed_at = case when $3 = 'signed' then coalesce(signed_at, $4::timestamptz, now()) else signed_at end where request_id = $1 and recipient_id = $2",
        [requestId, s.recipientId, st, s.signedDateTime ?? null]);
    }
    await db.query(
      `update signature_requests set status = $2, last_checked_at = now(), sent_at = coalesce(sent_at, case when $2 in ('sent','delivered','completed') then now() end) where id = $1`,
      [requestId, status]);
    if (status !== r.status && ["sent", "declined", "voided"].includes(status)) {
      await db.query("insert into activity(deal_id, user_id, action, target_id, detail) values ($1, $2, $3, $4, $5)",
        [r.deal_id, status === "sent" ? r.created_by : null, `sign.${status}`, r.document_id, JSON.stringify({ document: r.document_name })]);
      if (status === "sent") await notifyLater(db, r.deal_id, "people", r.created_by);
    }
  });
  if (status === "completed" && !r.signed_document_id) await fileSignedCopy(r);
  return status;
}

/** Downloads the signed PDF, files it under "Signed", and ticks the matching step. */
async function fileSignedCopy(r: Awaited<ReturnType<typeof requestRow>>) {
  const pdf = await ds.downloadSigned(r.firm_id, r.envelope_id);
  const id = crypto.randomUUID();
  const key = `deals/${r.deal_id}/${id}`;
  await storage().put(key, pdf);
  await withAdmin(async (db) => {
    // Lock the request so two checks running at once can't file the signed copy twice.
    const claimed = await db.query("select id from signature_requests where id = $1 and signed_document_id is null for update", [r.id]);
    if (!claimed.rowCount) return; // another process already filed it
    await db.query(
      `insert into documents(id, deal_id, name, section, note, storage_path, mime_type, size_bytes, sha256, uploaded_by)
       values ($1, $2, $3, 'signed', $4, $5, 'application/pdf', $6, $7, $8)`,
      [id, r.deal_id, `${r.document_name} (signed)`, "Signed through DocuSign. The certificate of completion is on the last page.", key, pdf.length,
        crypto.createHash("sha256").update(pdf).digest("hex"), r.created_by]);
    await db.query("update signature_requests set signed_document_id = $2, completed_at = now() where id = $1", [r.id, id]);
    await db.query(
      `update checklist_items set done = true, done_at = now(), done_by = null, doc_id = coalesce(doc_id, $3)
       where deal_id = $1 and deleted_at is null and not done and (id = $2 or (kind = 'sign' and doc_id = $4))`,
      [r.deal_id, r.item_id, id, r.document_id]);
    await db.query("insert into activity(deal_id, user_id, action, target_id, detail) values ($1, null, 'sign.completed', $2, $3)",
      [r.deal_id, r.document_id, JSON.stringify({ document: r.document_name })]);
    await enqueue(db, "process_file", { fileId: id });
    await notifyLater(db, r.deal_id, "broker", r.created_by);
    await notifyLater(db, r.deal_id, "people", r.created_by);
  });
}

/** Signature requests on a deal, for the broker's deal page and the client's page. */
export async function listForDeal(ctx: Ctx, dealId: string) {
  return withUser(ctx.userId, async (db) => {
    await access(db, ctx, dealId);
    return (await db.query(
      `select r.id, r.document_id, r.item_id, r.status, r.created_at, r.sent_at, r.completed_at, r.signed_document_id, r.last_error, f.name as document_name,
              coalesce((select json_agg(json_build_object('dealPersonId', s.deal_person_id, 'name', u.name, 'userId', u.id, 'status', s.status, 'order', s.routing_order) order by s.routing_order)
                        from signature_signers s join deal_people dp on dp.id = s.deal_person_id join users u on u.id = dp.user_id where s.request_id = r.id), '[]') as signers
       from signature_requests r join documents f on f.id = r.document_id
       where r.deal_id = $1 order by r.created_at desc`, [dealId])).rows;
  });
}
