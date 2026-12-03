import crypto from "node:crypto";
import path from "node:path";
import { withUser, type Db } from "../db";
import { log, type Ctx } from "../audit";
import { env } from "../env";
import { signToken, verifyToken, sha256 } from "../crypto";
import { storage } from "../adapters/storage";
import { badRequest, forbidden, notFound, HttpError } from "../errors";
import { access, isUuid } from "./access";
import { enqueue, runInlineJobs } from "./jobs";
import { notifyLater } from "./notify";

export const LINK_SECONDS = 300;
export const SECTIONS = ["review", "records", "signed", "from_client", "private"] as const;

const isZip = (b: Buffer) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const isTiff = (b: Buffer) => ["49492a00", "4d4d002a"].includes(b.subarray(0, 4).toString("hex"));
const isText = (b: Buffer) => !b.subarray(0, 8192).includes(0);
const TYPES: Record<string, { mime: string; magic: (b: Buffer) => boolean }> = {
  ".pdf": { mime: "application/pdf", magic: (b) => b.subarray(0, 5).toString() === "%PDF-" },
  ".docx": { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", magic: isZip },
  ".xlsx": { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", magic: isZip },
  ".csv": { mime: "text/csv", magic: isText },
  ".txt": { mime: "text/plain", magic: isText },
  ".png": { mime: "image/png", magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  ".jpg": { mime: "image/jpeg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  ".jpeg": { mime: "image/jpeg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  ".heic": { mime: "image/heic", magic: (b) => b.subarray(4, 8).toString() === "ftyp" },
  ".tif": { mime: "image/tiff", magic: isTiff },
  ".tiff": { mime: "image/tiff", magic: isTiff },
};
export const ACCEPT = Object.keys(TYPES).join(",");

function cleanName(name: string) {
  return path.basename(name || "file").replace(/[\u0000-\u001f<>:"/\\|?*]+/g, "_").trim().slice(0, 200) || "file";
}

export async function uploadDocument(ctx: Ctx, dealId: string, input: {
  fileName: string; data: Buffer; section?: string; note?: string; title?: string; replacesId?: string | null; itemId?: string | null;
}) {
  const fileName = cleanName(input.fileName);
  const ext = path.extname(fileName).toLowerCase();
  const type = TYPES[ext];
  if (!type) throw badRequest("That file type isn't supported. Use a PDF, Word, Excel or photo.");
  if (!input.data.length) throw badRequest("The file is empty");
  if (input.data.length > env.maxUploadBytes) throw badRequest(`Files must be under ${Math.round(env.maxUploadBytes / 1048576)} MB`);
  if (!type.magic(input.data)) throw badRequest("The file's contents don't match its type");

  const out = await withUser(ctx.userId, async (db) => {
    const a = await access(db, ctx, dealId, { act: true });
    const section = a.isBroker ? (input.section ?? "review") : "from_client";
    if (!SECTIONS.includes(section as never)) throw badRequest("Unknown section");
    let version = 1;
    if (input.replacesId) {
      if (!a.isBroker) throw forbidden();
      const prev = (await db.query("select version, replaced_by from documents where id = $1 and deal_id = $2", [input.replacesId, dealId])).rows[0];
      if (!prev) throw notFound("Document not found");
      if (prev.replaced_by) throw badRequest("Replace the newest version");
      version = prev.version + 1;
    }
    const id = crypto.randomUUID();
    const key = `deals/${dealId}/${id}`;
    await storage().put(key, input.data);
    const displayName = input.title?.trim() || fileName.replace(/\.[^.]+$/, "");
    await db.query(
      `insert into documents(id, deal_id, name, section, note, storage_path, mime_type, size_bytes, sha256, version, replaces, uploaded_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, dealId, displayName, section, input.note?.trim() || null, key, type.mime, input.data.length, sha256(input.data), version, input.replacesId || null, ctx.userId]);
    // A client upload for a to-do item links the file and ticks the item.
    if (input.itemId && isUuid(input.itemId)) {
      const it = (await db.query("select id, kind, who from checklist_items where id = $1 and deal_id = $2 and deleted_at is null", [input.itemId, dealId])).rows[0];
      if (it) {
        if (a.isBroker) await db.query("update checklist_items set doc_id = $2 where id = $1", [it.id, id]);
        else if (it.who === "client") await db.query("select app.complete_item($1, true)", [it.id]);
      }
    }
    await enqueue(db, "process_file", { fileId: id });
    await log(db, ctx, dealId, "doc.upload", id, { name: displayName, section, version, size: input.data.length });
    if (!a.isBroker) await notifyLater(db, dealId, "broker", ctx.userId);
    return { id, version };
  });
  await runInlineJobs();
  return out;
}

async function docRow(db: Db, id: string) {
  if (!isUuid(id)) throw notFound("Document not found");
  const d = (await db.query("select id, deal_id, name, section, mime_type, storage_path, scan_status from documents where id = $1", [id])).rows[0];
  if (!d) throw notFound("Document not found");
  return d as { id: string; deal_id: string; name: string; section: string; mime_type: string; storage_path: string; scan_status: string };
}

export async function updateDocument(ctx: Ctx, id: string, patch: { name?: string; note?: string; section?: string }) {
  return withUser(ctx.userId, async (db) => {
    const d = await docRow(db, id);
    await access(db, ctx, d.deal_id, { broker: true });
    if (patch.section && !SECTIONS.includes(patch.section as never)) throw badRequest("Unknown section");
    if (patch.name !== undefined && !patch.name.trim()) throw badRequest("Name the document");
    await db.query("update documents set name = coalesce($2, name), note = coalesce($3, note), section = coalesce($4, section) where id = $1",
      [id, patch.name?.trim() ?? null, patch.note ?? null, patch.section ?? null]);
    await log(db, ctx, d.deal_id, "doc.update", id, { name: d.name, ...patch });
    if (patch.section && patch.section !== d.section && d.section === "private") await notifyLater(db, d.deal_id, "people", ctx.userId);
  });
}

export async function deleteDocument(ctx: Ctx, id: string) {
  return withUser(ctx.userId, async (db) => {
    const d = await docRow(db, id);
    await access(db, ctx, d.deal_id, { broker: true });
    await db.query("update documents set deleted_at = now() where id = $1", [id]);
    await db.query("update checklist_items set doc_id = null where doc_id = $1", [id]);
    await log(db, ctx, d.deal_id, "doc.delete", id, { name: d.name });
  });
}

/** Checks access, records the view, and returns a 5-minute link tied to this person. */
export async function openLink(ctx: Ctx, id: string, inline: boolean) {
  return withUser(ctx.userId, async (db) => {
    const d = await docRow(db, id); // RLS: not found if this person can't see it
    if (d.scan_status !== "clean") throw new HttpError(409, d.scan_status === "infected"
      ? "This file failed the virus check and can't be opened" : "This file is still being checked. Try again in a moment.");
    await db.query("select app.mark_viewed($1)", [id]);
    await log(db, ctx, d.deal_id, inline ? "doc.view" : "doc.download", id, { name: d.name });
    return { url: `/api/file/${signToken({ f: id, u: ctx.userId, i: inline ? 1 : 0 }, LINK_SECONDS)}` };
  });
}

/** Serves a link; the permission check runs again, so removed people lose access at once. */
export async function serveLink(ctx: Ctx, token: string) {
  const t = verifyToken<{ f: string; u: string; i: number }>(token);
  if (!t) throw new HttpError(410, "This link has expired. Open the document again.");
  if (t.u !== ctx.userId) throw forbidden("This link belongs to someone else");
  const d = await withUser(ctx.userId, async (db) => {
    try {
      const doc = await docRow(db, t.f);
      if (doc.scan_status !== "clean") throw forbidden();
      return doc;
    } catch (e) {
      throw e instanceof HttpError ? forbidden("You no longer have access to this document") : e;
    }
  });
  return { name: d.name, mime: d.mime_type, bytes: await storage().get(d.storage_path), inline: t.i === 1 };
}
