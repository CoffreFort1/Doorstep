import { withUser } from "../db";
import { log, type Ctx } from "../audit";
import { badRequest, notFound } from "../errors";
import { access, isUuid } from "./access";
import { notifyLater } from "./notify";

export async function listMessages(ctx: Ctx, dealId: string, after?: string) {
  return withUser(ctx.userId, async (db) => {
    await access(db, ctx, dealId);
    const rows = (await db.query(
      `select m.id, m.text, m.created_at, m.sender_id, u.name as sender_name, u.role as sender_role
       from messages m left join users u on u.id = m.sender_id
       where m.deal_id = $1 and ($2::timestamptz is null or m.created_at > $2) order by m.created_at limit 500`, [dealId, after || null])).rows;
    await db.query("select app.touch($1, true)", [dealId]);
    return rows;
  });
}

export async function sendMessage(ctx: Ctx, dealId: string, text: string) {
  text = (text ?? "").trim();
  if (!text) throw badRequest("Write a message");
  if (text.length > 5000) throw badRequest("Messages are limited to 5,000 characters");
  return withUser(ctx.userId, async (db) => {
    const a = await access(db, ctx, dealId, { act: true });
    const r = await db.query("insert into messages(deal_id, sender_id, text) values ($1, $2, $3) returning id, created_at", [dealId, ctx.userId, text]);
    await db.query("select app.touch($1, true)", [dealId]);
    await notifyLater(db, dealId, a.isBroker ? "people" : "broker", ctx.userId);
    return r.rows[0] as { id: string; created_at: string };
  });
}

export async function listComments(ctx: Ctx, documentId: string) {
  if (!isUuid(documentId)) throw notFound("Document not found");
  return withUser(ctx.userId, async (db) => (await db.query(
    `select c.id, c.page, c.text, c.created_at, c.resolved_at, u.name as author_name, (c.author_id = $2) as mine
     from comments c left join users u on u.id = c.author_id where c.document_id = $1 order by c.created_at`, [documentId, ctx.userId])).rows);
}

export async function addComment(ctx: Ctx, documentId: string, input: { text: string; page?: number | null }) {
  const text = (input.text ?? "").trim();
  if (!text) throw badRequest("Write a comment");
  if (!isUuid(documentId)) throw notFound("Document not found");
  return withUser(ctx.userId, async (db) => {
    const d = (await db.query("select deal_id, name from documents where id = $1", [documentId])).rows[0]; // RLS
    if (!d) throw notFound("Document not found");
    const a = await access(db, ctx, d.deal_id);
    const page = input.page && Number.isInteger(Number(input.page)) && Number(input.page) > 0 ? Number(input.page) : null;
    const r = await db.query("insert into comments(deal_id, document_id, page, author_id, text) values ($1, $2, $3, $4, $5) returning id",
      [d.deal_id, documentId, page, ctx.userId, text.slice(0, 5000)]);
    await log(db, ctx, d.deal_id, "comment.add", documentId, { document: d.name, page });
    if (!a.isBroker) await notifyLater(db, d.deal_id, "broker", ctx.userId);
    return { id: r.rows[0].id as string };
  });
}

export async function resolveComment(ctx: Ctx, commentId: string, resolved: boolean) {
  if (!isUuid(commentId)) throw notFound("Comment not found");
  return withUser(ctx.userId, async (db) => {
    const c = (await db.query("select deal_id from comments where id = $1", [commentId])).rows[0];
    if (!c) throw notFound("Comment not found");
    await access(db, ctx, c.deal_id, { broker: true });
    await db.query("update comments set resolved_at = $2 where id = $1", [commentId, resolved ? new Date() : null]);
    await log(db, ctx, c.deal_id, resolved ? "comment.resolve" : "comment.reopen", commentId);
  });
}
