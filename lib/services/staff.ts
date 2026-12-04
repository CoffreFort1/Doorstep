// Staff console: every brokerage, its billing, and the switches staff need
// (suspend, let it use Doorstep for free, re-check with Stripe).
// Staff are a trusted operator, like the worker, so these run on the owner
// connection. They show counts and contacts, never deal contents or documents.
// Every change is written to the append-only staff audit log.
import { withAdmin, adminPool } from "../db";
import { env } from "../env";
import { HttpError, badRequest, notFound } from "../errors";
import * as billing from "../billing";
import { dashboardUrl } from "../stripe";
import { isUuid } from "./access";
import type { StaffUser } from "../staff-auth";

export interface StaffCtx { staff: StaffUser; ip: string | null }

async function audit(c: StaffCtx, firmId: string | null, action: string, detail: Record<string, unknown> = {}) {
  await adminPool().query("insert into staff_audit(staff_id, firm_id, action, detail, ip) values ($1, $2, $3, $4, $5)",
    [c.staff.id, firmId, action, JSON.stringify(detail), c.ip]);
}

export async function listFirms(q = "", filter = "") {
  const rows = (await adminPool().query(
    `select f.id, f.name, f.status, f.created_at, f.billing_status, f.comped, f.trial_ends_at, f.current_period_end,
            f.billing_problem_since, f.billed_seats, f.cancel_at_period_end,
            o.name as owner_name, o.email as owner_email,
            (select count(*) from users u where u.firm_id = f.id and u.role = 'broker' and u.disabled_at is null)::int as active_brokers,
            (select count(*) from deals d where d.firm_id = f.id and d.status = 'active')::int as active_deals,
            (select max(s.last_seen_at) from sessions s join users u on u.id = s.user_id where u.firm_id = f.id) as last_active_at
     from firms f
     left join lateral (select name, email from users where firm_id = f.id and firm_role = 'owner' order by created_at limit 1) o on true
     where ($1 = '' or f.name ilike '%' || $1 || '%' or o.email ilike '%' || $1 || '%' or o.name ilike '%' || $1 || '%')
     order by f.created_at desc limit 500`, [String(q).slice(0, 100)])).rows;
  const out = rows.map((r) => ({ ...r, ...billing.accessOf(r) }));
  const totals = out.reduce((t, r) => { t[r.state] = (t[r.state] ?? 0) + 1; return t; }, {} as Record<string, number>);
  return { billingEnabled: env.billingEnabled, simulated: env.billingSimulated, totals, firms: filter ? out.filter((r) => r.state === filter) : out };
}

export async function getFirm(firmId: string) {
  if (!isUuid(firmId)) throw notFound("Brokerage not found");
  const db = adminPool();
  const f = (await db.query(
    `select id, name, phone, status, created_at, billing_status, comped, comped_reason, suspended_reason, stripe_customer_id, stripe_subscription_id,
            billed_seats, trial_ends_at, current_period_end, cancel_at_period_end, billing_problem_since, billing_checked_at
     from firms where id = $1`, [firmId])).rows[0];
  if (!f) throw notFound("Brokerage not found");
  const members = (await db.query(
    `select u.id, u.name, u.email, u.phone, u.firm_role, u.totp_enabled, u.disabled_at, u.created_at,
            (select count(*) from deals d where d.broker_id = u.id and d.status = 'active')::int as active_deals,
            (select max(s.last_seen_at) from sessions s where s.user_id = u.id) as last_active_at
     from users u where u.firm_id = $1 and u.role = 'broker'
     order by u.disabled_at nulls first, case u.firm_role when 'owner' then 0 when 'admin' then 1 else 2 end, u.name`, [firmId])).rows;
  const deals = (await db.query(
    `select count(*) filter (where status = 'active')::int as active, count(*) filter (where status = 'closed')::int as closed,
            count(*)::int as total from deals where firm_id = $1`, [firmId])).rows[0];
  const clients = (await db.query(
    "select count(distinct dp.user_id)::int as n from deal_people dp join deals d on d.id = dp.deal_id where d.firm_id = $1 and dp.removed_at is null", [firmId])).rows[0].n;
  const docusign = (await db.query("select account_name, connected_at, last_error from docusign_connections where firm_id = $1", [firmId])).rows[0] ?? null;
  const log = (await db.query(
    `select a.id, a.action, a.detail, a.created_at, s.name as staff_name, s.email as staff_email
     from staff_audit a left join staff_users s on s.id = a.staff_id where a.firm_id = $1 order by a.id desc limit 50`, [firmId])).rows;
  const events = (await db.query("select id, type, received_at from stripe_events where firm_id = $1 order by received_at desc limit 20", [firmId])).rows;
  return {
    firm: { ...f, ...billing.accessOf(f) }, members, deals, clients, docusign, log, events,
    links: {
      customer: f.stripe_customer_id && !env.billingSimulated ? dashboardUrl("customers", f.stripe_customer_id) : null,
      subscription: f.stripe_subscription_id && !env.billingSimulated ? dashboardUrl("subscriptions", f.stripe_subscription_id) : null,
    },
  };
}

const reasonOf = (r: unknown) => {
  const s = String(r ?? "").trim();
  if (!s) throw badRequest("Write a short reason (it goes in the audit log)");
  return s.slice(0, 500);
};

/** Suspends a brokerage: its brokers are signed out and can't sign in. Clients keep viewing their pages. Billing is not changed. */
export async function suspend(c: StaffCtx, firmId: string, reason: unknown) {
  const why = reasonOf(reason);
  await withAdmin(async (db) => {
    const r = await db.query("update firms set status = 'suspended', suspended_reason = $2 where id = $1 and status = 'active'", [firmId, why]);
    if (!r.rowCount) throw new HttpError(409, "That brokerage isn't active");
    await db.query(
      "update sessions set revoked_at = now() where revoked_at is null and kind = 'broker' and user_id in (select id from users where firm_id = $1)", [firmId]);
  });
  await audit(c, firmId, "firm.suspend", { reason: why });
}

export async function unsuspend(c: StaffCtx, firmId: string, reason: unknown) {
  const why = reasonOf(reason);
  const r = await adminPool().query("update firms set status = 'active', suspended_reason = null where id = $1 and status = 'suspended'", [firmId]);
  if (!r.rowCount) throw new HttpError(409, "That brokerage isn't suspended");
  await audit(c, firmId, "firm.unsuspend", { reason: why });
}

/** Free use (pilots, partners). Turning it off puts the brokerage back on its Stripe status. */
export async function setComped(c: StaffCtx, firmId: string, comped: boolean, reason: unknown) {
  const why = reasonOf(reason);
  const r = await adminPool().query("update firms set comped = $2, comped_reason = case when $2 then $3 else null end where id = $1", [firmId, comped, why]);
  if (!r.rowCount) throw notFound("Brokerage not found");
  await audit(c, firmId, comped ? "firm.comp" : "firm.uncomp", { reason: why });
  if (!comped) await billing.syncSeats(firmId);
}

/** Re-reads the subscription from Stripe and fixes the seat count. */
export async function refreshBilling(c: StaffCtx, firmId: string) {
  if (!isUuid(firmId)) throw notFound("Brokerage not found");
  await billing.refreshFirm(firmId);
  await billing.syncSeats(firmId);
  await audit(c, firmId, "firm.billing_refresh");
}

export async function staffAuditRecent() {
  return (await adminPool().query(
    `select a.id, a.action, a.detail, a.created_at, a.firm_id, f.name as firm_name, s.name as staff_name
     from staff_audit a left join staff_users s on s.id = a.staff_id left join firms f on f.id = a.firm_id order by a.id desc limit 100`)).rows;
}
