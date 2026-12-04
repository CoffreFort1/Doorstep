// The brokerage: its agents, invitations, roles and settings.
//   owner  - signed the brokerage up; everything an admin can do, plus making admins
//   admin  - sees every deal in the brokerage, invites agents, reassigns deals, connects DocuSign
//   agent  - sees and runs their own deals
import { withUser, withAdmin } from "../db";
import { log, type Ctx } from "../audit";
import { env } from "../env";
import { createBrokerInvite } from "../auth";
import { sendEmail } from "../adapters/email";
import { badRequest, forbidden, notFound } from "../errors";
import { isUuid } from "./access";

async function me(ctx: Ctx) {
  return withUser(ctx.userId, async (db) => {
    const u = (await db.query(
      "select u.id, u.name, u.firm_id, u.firm_role, f.name as firm_name from users u join firms f on f.id = u.firm_id where u.id = $1 and u.role = 'broker'",
      [ctx.userId])).rows[0];
    if (!u) throw forbidden();
    return u as { id: string; name: string; firm_id: string; firm_role: "owner" | "admin" | "agent"; firm_name: string };
  });
}
const isAdmin = (r: string) => r === "owner" || r === "admin";

export async function getTeam(ctx: Ctx) {
  const m = await me(ctx);
  return withUser(ctx.userId, async (db) => {
    const firm = (await db.query("select id, name, phone, status, created_at from firms where id = $1", [m.firm_id])).rows[0];
    const members = (await db.query(
      `select u.id, u.name, u.email, u.phone, u.firm_role, u.totp_enabled, u.disabled_at, u.created_at,
              (select count(*) from deals d where d.broker_id = u.id and d.status = 'active')::int as active_deals
       from users u where u.firm_id = $1 and u.role = 'broker'
       order by u.disabled_at nulls first, case u.firm_role when 'owner' then 0 when 'admin' then 1 else 2 end, u.name`, [m.firm_id])).rows;
    const invites = isAdmin(m.firm_role) ? (await db.query( // RLS: admins only
      `select id, email, firm_role, created_at, expires_at from broker_invites
       where accepted_at is null and revoked_at is null and expires_at > now() order by created_at desc`)).rows : [];
    return { firm, me: { id: m.id, firmRole: m.firm_role }, members, invites };
  });
}

export async function updateFirm(ctx: Ctx, patch: { name?: string; phone?: string }) {
  const m = await me(ctx);
  if (!isAdmin(m.firm_role)) throw forbidden("Only the owner or an admin can change brokerage details");
  if (patch.name !== undefined && !patch.name.trim()) throw badRequest("Enter the brokerage name");
  await withUser(ctx.userId, async (db) => {
    await db.query("update firms set name = coalesce($2, name), phone = coalesce($3, phone) where id = $1",
      [m.firm_id, patch.name?.trim() ?? null, patch.phone?.trim() ?? null]);
    await log(db, ctx, null, "firm.update", m.firm_id, patch);
  });
}

export async function inviteAgent(ctx: Ctx, input: { email: string; role?: "admin" | "agent" }) {
  const m = await me(ctx);
  if (!isAdmin(m.firm_role)) throw forbidden("Only the owner or an admin can invite agents");
  const role = input.role === "admin" ? "admin" : "agent";
  if (role === "admin" && m.firm_role !== "owner") throw forbidden("Only the owner can invite admins");
  const token = await createBrokerInvite(m.firm_id, m.id, input.email, role);
  await withUser(ctx.userId, (db) => log(db, ctx, null, "firm.invite", null, { email: input.email.trim().toLowerCase(), role }));
  await sendEmail({
    to: input.email.trim().toLowerCase(),
    subject: `${m.name} invited you to ${m.firm_name} on Doorstep`,
    text: `${m.name} invited you to join ${m.firm_name} on Doorstep${role === "admin" ? " as an admin" : ""}.\n\nCreate your account (link valid for 7 days):\n${env.appUrl}/join/${token}`,
  });
  return { ok: true, link: env.playground ? `${env.appUrl}/join/${token}` : undefined };
}

export async function revokeInvite(ctx: Ctx, inviteId: string) {
  const m = await me(ctx);
  if (!isAdmin(m.firm_role) || !isUuid(inviteId)) throw forbidden();
  await withUser(ctx.userId, async (db) => {
    const r = await db.query("update broker_invites set revoked_at = now() where id = $1 and accepted_at is null", [inviteId]);
    if (!r.rowCount) throw notFound("Invitation not found");
  });
}

/** Change an agent's role, or deactivate/reactivate them. */
export async function updateMember(ctx: Ctx, userId: string, patch: { role?: "admin" | "agent"; active?: boolean }) {
  const m = await me(ctx);
  if (!isUuid(userId)) throw notFound("Agent not found");
  if (!isAdmin(m.firm_role)) throw forbidden("Only the owner or an admin can manage agents");
  if (userId === m.id) throw badRequest("You can't change your own role or deactivate yourself");
  await withAdmin(async (db) => {
    const t = (await db.query("select id, name, firm_role, disabled_at from users where id = $1 and firm_id = $2 and role = 'broker'", [userId, m.firm_id])).rows[0];
    if (!t) throw notFound("Agent not found");
    if (t.firm_role === "owner") throw forbidden("The owner can't be changed or deactivated");
    if (patch.role) {
      if (m.firm_role !== "owner") throw forbidden("Only the owner can make or remove admins");
      if (!["admin", "agent"].includes(patch.role)) throw badRequest("Unknown role");
      await db.query("update users set firm_role = $2 where id = $1", [userId, patch.role]);
    }
    if (patch.active !== undefined) {
      if (patch.active) await db.query("update users set disabled_at = null where id = $1", [userId]);
      else {
        // Deactivated agents can't sign in; their deals stay with the brokerage for reassignment.
        await db.query("update users set disabled_at = now() where id = $1", [userId]);
        await db.query("update sessions set revoked_at = now() where user_id = $1 and revoked_at is null", [userId]);
      }
    }
    await db.query("insert into activity(deal_id, user_id, action, target_id, detail) values (null, $1, 'firm.member_update', $2, $3)",
      [m.id, userId, JSON.stringify({ name: t.name, ...patch })]);
  });
}
