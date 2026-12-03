import { withUser, type Db } from "../db";
import { log, type Ctx } from "../audit";
import { badRequest, notFound } from "../errors";
import { access, isUuid } from "./access";
import { notifyLater } from "./notify";

const KINDS = ["sign", "upload", "review", "other"];

function checkSignUrl(u: string | null | undefined) {
  if (!u) return null;
  try {
    const url = new URL(u.trim());
    if (url.protocol !== "https:") throw new Error();
    return url.toString();
  } catch { throw badRequest("The signing link must be a full https:// address (for example from DocuSign or Dropbox Sign)"); }
}

export async function addItem(ctx: Ctx, dealId: string, input: { label: string; kind?: string; who?: string; docId?: string | null; signUrl?: string | null }) {
  if (!input.label?.trim()) throw badRequest("Describe the step");
  const kind = input.kind ?? "other";
  if (!KINDS.includes(kind)) throw badRequest("Unknown kind");
  return withUser(ctx.userId, async (db) => {
    await access(db, ctx, dealId, { broker: true });
    const r = await db.query(
      `insert into checklist_items(deal_id, label, kind, who, doc_id, sign_url, position)
       values ($1, $2, $3, $4, $5, $6, coalesce((select max(position) + 1 from checklist_items where deal_id = $1), 0)) returning id`,
      [dealId, input.label.trim(), kind, input.who === "other" || kind === "other" ? "other" : "client", input.docId || null, checkSignUrl(input.signUrl)]);
    await log(db, ctx, dealId, "item.add", r.rows[0].id, { label: input.label.trim() });
    return { id: r.rows[0].id as string };
  });
}

async function itemRow(db: Db, id: string) {
  if (!isUuid(id)) throw notFound("Step not found");
  const it = (await db.query("select id, deal_id, label, who from checklist_items where id = $1 and deleted_at is null", [id])).rows[0];
  if (!it) throw notFound("Step not found");
  return it as { id: string; deal_id: string; label: string; who: string };
}

export async function updateItem(ctx: Ctx, id: string, patch: { label?: string; kind?: string; who?: string; docId?: string | null; signUrl?: string | null; position?: number }) {
  return withUser(ctx.userId, async (db) => {
    const it = await itemRow(db, id);
    await access(db, ctx, it.deal_id, { broker: true });
    if (patch.kind && !KINDS.includes(patch.kind)) throw badRequest("Unknown kind");
    if (patch.label !== undefined && !patch.label.trim()) throw badRequest("Describe the step");
    await db.query(
      `update checklist_items set label = coalesce($2, label), kind = coalesce($3, kind), who = coalesce($4, who),
         doc_id = case when $5::boolean then $6::uuid else doc_id end,
         sign_url = case when $7::boolean then $8 else sign_url end, position = coalesce($9, position)
       where id = $1`,
      [id, patch.label?.trim() ?? null, patch.kind ?? null, patch.who ?? null, patch.docId !== undefined, patch.docId || null,
        patch.signUrl !== undefined, checkSignUrl(patch.signUrl), patch.position ?? null]);
    await log(db, ctx, it.deal_id, "item.update", id, { label: it.label });
  });
}

export async function deleteItem(ctx: Ctx, id: string) {
  return withUser(ctx.userId, async (db) => {
    const it = await itemRow(db, id);
    await access(db, ctx, it.deal_id, { broker: true });
    await db.query("update checklist_items set deleted_at = now() where id = $1", [id]);
    await log(db, ctx, it.deal_id, "item.delete", id, { label: it.label });
  });
}

/** The broker ticks any step; a client (or acting helper) ticks their own steps. */
export async function setDone(ctx: Ctx, id: string, done: boolean) {
  return withUser(ctx.userId, async (db) => {
    const it = await itemRow(db, id);
    const a = await access(db, ctx, it.deal_id, { act: true });
    await db.query("select app.complete_item($1, $2)", [id, !!done]); // checks who may tick what
    await log(db, ctx, it.deal_id, done ? "item.done" : "item.undone", id, { label: it.label });
    if (!a.isBroker) await notifyLater(db, it.deal_id, "broker", ctx.userId);
  });
}
