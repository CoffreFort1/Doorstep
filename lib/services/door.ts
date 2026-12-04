import { withUser } from "../db";
import { log, type Ctx } from "../audit";
import { forbidden } from "../errors";
import { access } from "./access";

/** Deals this client/helper belongs to (for the "which property?" picker). */
export async function myDoors(ctx: Ctx) {
  return withUser(ctx.userId, async (db) => (await db.query(
    `select d.id, d.address, d.city, d.state, d.status, dp.role from deal_people dp join deals d on d.id = dp.deal_id
     where dp.user_id = $1 and dp.removed_at is null and d.status <> 'archived' order by d.created_at desc`, [ctx.userId])).rows);
}

/** Everything the client's single page shows. Private broker documents never appear (RLS). */
export async function getDoor(ctx: Ctx, dealId: string) {
  return withUser(ctx.userId, async (db) => {
    const a = await access(db, ctx, dealId);
    if (a.isBroker) throw forbidden("Use \"Preview as client\" from your deal page");
    const q = async (sql: string, p: unknown[] = [dealId]) => (await db.query(sql, p)).rows;
    const [me] = await q(`select dp.id as deal_person_id, dp.role, dp.can_act, dp.last_read_at, dp.last_seen_at, u.name from deal_people dp join users u on u.id = dp.user_id
                          where dp.deal_id = $1 and dp.user_id = $2 and dp.removed_at is null`, [dealId, ctx.userId]);
    const [broker] = await q("select u.name, f.name as firm, coalesce(u.phone, f.phone) as phone, u.email from deals d join users u on u.id = d.broker_id join firms f on f.id = d.firm_id where d.id = $1");
    const items = await q(`select i.id, i.label, i.kind, i.who, i.done, i.done_at, i.doc_id, i.sign_url, i.position
                           from checklist_items i where i.deal_id = $1 and i.deleted_at is null order by i.position, i.created_at`);
    const documents = await q(
      `select f.id, f.name, f.section, f.note, f.mime_type, f.scan_status, f.text_status, f.created_at, f.version,
              (f.uploaded_by = $2) as mine, u.name as uploaded_by_name,
              exists(select 1 from doc_views v where v.document_id = f.id and v.user_id = $2) as viewed,
              (select count(*) from comments c where c.document_id = f.id)::int as comment_count
       from documents f left join users u on u.id = f.uploaded_by
       where f.deal_id = $1 and f.replaced_by is null order by f.created_at desc`, [dealId, ctx.userId]);
    const messages = await q(`select m.id, m.text, m.created_at, m.sender_id, u.name as sender_name, u.role as sender_role
                              from messages m left join users u on u.id = m.sender_id where m.deal_id = $1 order by m.created_at`);
    const helpers = me.role === "client"
      ? await q(`select dp.id, dp.relation, dp.can_act, u.name, u.email from deal_people dp join users u on u.id = dp.user_id
                 where dp.deal_id = $1 and dp.role = 'helper' and dp.removed_at is null order by dp.created_at`)
      : [];
    const signatures = await q(
      `select r.id, r.document_id, r.item_id, r.status, f.name as document_name,
              s.status as my_status, s.routing_order,
              (select count(*) from signature_signers x where x.request_id = r.id and x.status = 'pending' and x.routing_order < s.routing_order)::int as waiting_on_others
       from signature_requests r join documents f on f.id = r.document_id
       join signature_signers s on s.request_id = r.id
       join deal_people dp on dp.id = s.deal_person_id and dp.user_id = $2
       where r.deal_id = $1 and r.status in ('sent', 'delivered', 'completed') order by r.created_at desc`, [dealId, ctx.userId]);
    const unread = messages.filter((m) => m.sender_id !== ctx.userId && new Date(m.created_at) > new Date(me.last_read_at)).length;
    // Log a visit at most every 30 minutes, not on every refresh.
    if (!me.last_seen_at || Date.now() - new Date(me.last_seen_at).getTime() > 30 * 60_000) await log(db, ctx, dealId, "door.open", null);
    await db.query("select app.touch($1, false)", [dealId]);
    return { deal: a.deal, me: { name: me.name, role: me.role, canAct: a.canAct }, broker, items, documents, messages, helpers, unread, signatures };
  });
}
