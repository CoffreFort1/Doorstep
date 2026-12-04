import { withUser } from "../db";
import { log, type Ctx } from "../audit";
import { badRequest, forbidden } from "../errors";
import { access } from "./access";

// Checklist templates (from the Doorstep prototype). "who": the client does it,
// or someone else does (inspector, title company...).
export const TEMPLATES: Record<string, { label: string; kind: string; items: [string, "sign" | "upload" | "review" | "other"][] }> = {
  listing: { label: "Listing", kind: "Listing", items: [
    ["Review and sign the listing agreement", "sign"], ["Upload your property tax bill", "upload"],
    ["Fill in the seller disclosure", "review"], ["Send copies of current leases", "upload"],
    ["Review the marketing flyer", "review"], ["Buyer inspection", "other"], ["Sign the purchase contract", "sign"]] },
  sale: { label: "Purchase", kind: "Sale", items: [
    ["Review the purchase contract", "review"], ["Sign the purchase contract", "sign"], ["Upload proof of funds", "upload"],
    ["Inspection report", "other"], ["Review the title commitment", "review"], ["Closing date set", "other"]] },
  lease: { label: "Lease", kind: "Lease", items: [
    ["Review the lease draft", "review"], ["Upload your business license", "upload"], ["Sign the lease", "sign"], ["Security deposit received", "other"]] },
  x1031: { label: "1031 exchange purchase", kind: "1031 purchase", items: [
    ["Identify replacement property (45-day deadline)", "other"], ["Upload the exchange agreement from your intermediary", "upload"],
    ["Review the purchase contract", "review"], ["Sign the purchase contract", "sign"], ["Review the title commitment", "review"], ["Close within 180 days", "other"]] },
  blank: { label: "Blank", kind: "Other", items: [] },
};

/**
 * Deal cards with progress and what needs attention. Agents see their own deals;
 * owners and admins see every deal in the brokerage (scope "all") or just theirs ("mine").
 */
export async function listDeals(ctx: Ctx, scope: "mine" | "all" = "all") {
  return withUser(ctx.userId, async (db) => {
    if (!(await db.query("select app.is_broker() as b")).rows[0].b) throw forbidden();
    return (await db.query(
      `select d.id, d.address, d.city, d.state, d.kind, d.status, d.created_at, d.closed_at,
              d.broker_id, ag.name as agent_name,
              c.name as client_name, cp.last_seen_at as client_last_seen,
              (select count(*) from checklist_items i where i.deal_id = d.id and i.deleted_at is null)::int as total,
              (select count(*) from checklist_items i where i.deal_id = d.id and i.deleted_at is null and i.done)::int as done,
              (select label from checklist_items i where i.deal_id = d.id and i.deleted_at is null and not i.done and i.who = 'client' order by i.position limit 1) as next_step,
              (select count(*) from messages m join users mu on mu.id = m.sender_id where m.deal_id = d.id and mu.role = 'person' and m.created_at > d.broker_last_seen_at)::int as unread,
              (select count(*) from comments x join users xu on xu.id = x.author_id where x.deal_id = d.id and x.resolved_at is null and xu.role = 'person')::int as open_comments,
              (select count(*) from documents f where f.deal_id = d.id and f.section = 'from_client' and f.deleted_at is null and f.created_at > d.broker_last_seen_at)::int as new_uploads
       from deals d
       left join users ag on ag.id = d.broker_id
       left join deal_people cp on cp.deal_id = d.id and cp.role = 'client' and cp.removed_at is null
       left join users c on c.id = cp.user_id
       where app.is_broker_of(d.id) and ($2 = 'all' or d.broker_id = $1)
       order by (d.status = 'active') desc, d.created_at desc`, [ctx.userId, scope])).rows;
  });
}

export async function createDeal(ctx: Ctx, input: { address: string; city?: string; state?: string; template?: string; brokerId?: string }) {
  const address = input.address?.trim();
  if (!address) throw badRequest("Enter the property address");
  const tpl = TEMPLATES[input.template ?? "blank"];
  if (!tpl) throw badRequest("Unknown template");
  return withUser(ctx.userId, async (db) => {
    // RLS: only owners/admins may create a deal for another agent in their brokerage.
    const r = await db.query(
      "insert into deals(firm_id, broker_id, address, city, state, kind) values (app.my_firm(), $1, $2, $3, $4, $5) returning id",
      [input.brokerId || ctx.userId, address, input.city?.trim() || null, input.state?.trim().toUpperCase().slice(0, 2) || null, tpl.kind]);
    const dealId = r.rows[0].id as string;
    for (const [i, [label, kind]] of tpl.items.entries()) {
      await db.query("insert into checklist_items(deal_id, label, kind, who, position) values ($1, $2, $3, $4, $5)",
        [dealId, label, kind, kind === "other" ? "other" : "client", i]);
    }
    await log(db, ctx, dealId, "deal.create", dealId, { address, template: input.template ?? "blank" });
    return { id: dealId };
  });
}

export async function updateDeal(ctx: Ctx, dealId: string, patch: { address?: string; city?: string; state?: string; kind?: string; status?: string; brokerId?: string }) {
  return withUser(ctx.userId, async (db) => {
    await access(db, ctx, dealId, { broker: true });
    if (patch.status && !["active", "closed", "archived"].includes(patch.status)) throw badRequest("Unknown status");
    if (patch.address !== undefined && !patch.address.trim()) throw badRequest("Enter the property address");
    if (patch.brokerId) {
      // RLS lets only owners/admins hand a deal to another agent of the same brokerage.
      const r = await db.query("update deals set broker_id = $2 where id = $1", [dealId, patch.brokerId]).catch((e) => {
        if (/row-level security/.test(String(e.message))) throw forbidden("Only the brokerage owner or an admin can reassign deals");
        throw e;
      });
      if (!r.rowCount) throw forbidden("Only the brokerage owner or an admin can reassign deals");
    }
    await db.query(
      `update deals set address = coalesce($2, address), city = coalesce($3, city), state = coalesce($4, state), kind = coalesce($5, kind),
         status = coalesce($6, status), closed_at = case when $6 = 'active' then null when $6 is not null and closed_at is null then now() else closed_at end
       where id = $1`,
      [dealId, patch.address?.trim() ?? null, patch.city?.trim() ?? null, patch.state?.trim().toUpperCase().slice(0, 2) ?? null,
        patch.kind?.trim() ?? null, patch.status ?? null]);
    await log(db, ctx, dealId, patch.status ? `deal.${patch.status}` : patch.brokerId ? "deal.reassign" : "deal.update", dealId, patch);
  });
}

/** Everything the broker's deal page shows. */
export async function getDealForBroker(ctx: Ctx, dealId: string) {
  return withUser(ctx.userId, async (db) => {
    const a = await access(db, ctx, dealId, { broker: true });
    const q = async (sql: string) => (await db.query(sql, [dealId])).rows;
    const [people, items, documents, messages, comments, searches, activity] = await Promise.all([
      q(`select dp.id, dp.role, dp.relation, dp.can_act, dp.last_seen_at, dp.created_at, u.id as user_id, u.name, u.email, u.phone
         from deal_people dp join users u on u.id = dp.user_id where dp.deal_id = $1 and dp.removed_at is null order by dp.role, dp.created_at`),
      q(`select id, label, kind, who, doc_id, sign_url, position, done, done_at from checklist_items where deal_id = $1 and deleted_at is null order by position, created_at`),
      q(`select f.id, f.name, f.section, f.note, f.mime_type, f.size_bytes, f.version, f.replaced_by, f.scan_status, f.text_status, f.text_error, f.created_at,
                u.name as uploaded_by_name, (u.role = 'person') as from_client,
                coalesce((select json_agg(json_build_object('name', vu.name, 'at', v.last_viewed_at)) from doc_views v join users vu on vu.id = v.user_id
                          where v.document_id = f.id and vu.role = 'person'), '[]') as viewed_by
         from documents f left join users u on u.id = f.uploaded_by where f.deal_id = $1 order by f.created_at desc`),
      q(`select m.id, m.text, m.created_at, m.sender_id, u.name as sender_name from messages m left join users u on u.id = m.sender_id where m.deal_id = $1 order by m.created_at`),
      q(`select c.id, c.document_id, c.page, c.text, c.created_at, c.resolved_at, u.name as author_name, f.name as document_name
         from comments c left join users u on u.id = c.author_id join documents f on f.id = c.document_id where c.deal_id = $1 order by c.created_at desc`),
      q(`select s.q, s.hit, s.created_at, u.name from searches s left join users u on u.id = s.user_id where s.deal_id = $1 order by s.id desc limit 30`),
      q(`select a.action, a.detail, a.created_at, u.name, u.role from activity a left join users u on u.id = a.user_id where a.deal_id = $1 order by a.id desc limit 150`),
    ]);
    const agents = (await db.query(
      "select id, name, firm_role from users where firm_id = $1 and role = 'broker' and disabled_at is null order by name", [a.deal.firm_id])).rows;
    const agent = agents.find((x) => x.id === a.deal.broker_id) ?? null;
    await db.query("select app.touch($1, true)", [dealId]);
    return { deal: a.deal, agent, agents, people, items, documents, messages, comments, searches, activity };
  });
}

export async function exportActivityCsv(ctx: Ctx, dealId: string) {
  return withUser(ctx.userId, async (db) => {
    await access(db, ctx, dealId, { broker: true });
    const rows = (await db.query(
      `select a.id, a.created_at, u.name, u.email, a.action, a.detail, a.ip from activity a left join users u on u.id = a.user_id
       where a.deal_id = $1 order by a.id`, [dealId])).rows;
    const cell = (v: unknown) => {
      let s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return `"${s.replace(/"/g, '""')}"`;
    };
    await log(db, ctx, dealId, "activity.export", dealId, { rows: rows.length });
    return [["id", "time", "person", "email", "action", "detail", "source_address"].join(","),
      ...rows.map((r) => [r.id, new Date(r.created_at).toISOString(), r.name, r.email, r.action, r.detail, r.ip].map(cell).join(","))].join("\n");
  });
}
