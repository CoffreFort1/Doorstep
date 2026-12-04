import { withUser, withAdmin } from "../db";
import { log, type Ctx } from "../audit";
import { env } from "../env";
import { issueDoorLink, revokeDoorLinks, currentDoorToken } from "../auth";
import { sendEmail } from "../adapters/email";
import { badRequest, forbidden, notFound } from "../errors";
import { access, isUuid } from "./access";

const normEmail = (e: string) => (e ?? "").trim().toLowerCase();

/**
 * Adds a client (broker only) or a helper (broker, or the client inviting
 * family or an attorney), then emails them their personal door link.
 */
export async function addPerson(ctx: Ctx, dealId: string, input: {
  email: string; name: string; phone?: string; role: "client" | "helper"; relation?: string; canAct?: boolean; message?: string;
}) {
  const email = normEmail(input.email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest("Enter a valid email address");
  if (!input.name?.trim()) throw badRequest("Enter their name");
  if (!["client", "helper"].includes(input.role)) throw badRequest("Choose client or helper");

  const prep = await withUser(ctx.userId, async (db) => {
    const a = await access(db, ctx, dealId);
    if (input.role === "client" && !a.isBroker) throw forbidden("Only your broker can add the client");
    if (input.role === "helper" && !(a.isBroker || (a.role === "client" && a.canAct))) throw forbidden("Only the client or broker can invite helpers");
    const inviter = (await db.query("select name from users where id = $1", [ctx.userId])).rows[0];
    const broker = (await db.query("select u.name, f.name as firm from deals d join users u on u.id = d.broker_id join firms f on f.id = d.firm_id where d.id = $1", [dealId])).rows[0];
    return { a, inviter, broker };
  });

  const result = await withAdmin(async (db) => {
    let user = (await db.query("select id, role from users where email = $1", [email])).rows[0];
    if (user?.role === "broker") throw badRequest("That's the broker's own email");
    if (!user) {
      user = (await db.query("insert into users(email, name, phone, role) values ($1, $2, $3, 'person') returning id, role",
        [email, input.name.trim(), input.phone?.trim() || null])).rows[0];
    }
    if ((await db.query("select 1 from deal_people where deal_id = $1 and user_id = $2 and removed_at is null", [dealId, user.id])).rowCount) {
      throw badRequest("This person is already in the deal");
    }
    if (input.role === "client" && (await db.query("select 1 from deal_people where deal_id = $1 and role = 'client' and removed_at is null", [dealId])).rowCount) {
      throw badRequest("This deal already has a client. Add others as helpers.");
    }
    const dp = (await db.query(
      `insert into deal_people(deal_id, user_id, role, relation, can_act, invited_by) values ($1, $2, $3, $4, $5, $6) returning id`,
      [dealId, user.id, input.role, input.relation?.trim() || null, input.role === "client" ? true : input.canAct !== false, ctx.userId])).rows[0];
    await log(db, ctx, dealId, input.role === "client" ? "person.add_client" : "person.add_helper", user.id,
      { name: input.name.trim(), relation: input.relation ?? null });
    return { dealPersonId: dp.id as string };
  });

  const token = await issueDoorLink(result.dealPersonId);
  const first = input.name.trim().split(" ")[0];
  const from = prep.a.isBroker ? `${prep.broker.name}${prep.broker.firm ? ` (${prep.broker.firm})` : ""}` : prep.inviter.name;
  await sendEmail({
    to: email,
    subject: `${from} shared ${prep.a.deal.address} with you`,
    text: `Hi ${first},\n\n${from} set up a private page for ${prep.a.deal.address}${input.role === "helper" ? " so you can help" : ""}. You'll find the documents, your to-do list and messages there.\n${input.message?.trim() ? `\n"${input.message.trim()}"\n` : ""}\nOpen your page:\n${env.appUrl}/door/${token}\n\nKeep this email: the link is yours. Each time you use a new phone or computer, we'll email you a 6-digit code to make sure it's you.`,
  });
  return { ...result, link: env.playground ? `${env.appUrl}/door/${token}` : undefined };
}

async function personRow(dealPersonId: string) {
  if (!isUuid(dealPersonId)) throw notFound("Person not found");
  return withAdmin(async (db) => (await db.query(
    "select dp.id, dp.deal_id, dp.role, dp.user_id, u.name, u.email from deal_people dp join users u on u.id = dp.user_id where dp.id = $1 and dp.removed_at is null",
    [dealPersonId])).rows[0]);
}

/** Emails a fresh door link (the old one stops working). */
export async function resendLink(ctx: Ctx, dealPersonId: string) {
  const p = await personRow(dealPersonId);
  if (!p) throw notFound("Person not found");
  const deal = await withUser(ctx.userId, async (db) => {
    const a = await access(db, ctx, p.deal_id);
    if (!(a.isBroker || (a.role === "client" && p.role === "helper"))) throw forbidden();
    await log(db, ctx, p.deal_id, "person.resend_link", p.user_id, { name: p.name });
    return a.deal;
  });
  const token = await issueDoorLink(p.id);
  await sendEmail({ to: p.email, subject: `Your link for ${deal.address}`,
    text: `Hi ${p.name.split(" ")[0]},\n\nHere is your new link for ${deal.address} (the old one no longer works):\n${env.appUrl}/door/${token}` });
  return { link: env.playground ? `${env.appUrl}/door/${token}` : undefined };
}

/** Removes someone from the deal: their access ends immediately and their links stop working. */
export async function removePerson(ctx: Ctx, dealPersonId: string) {
  const p = await personRow(dealPersonId);
  if (!p) throw notFound("Person not found");
  await withUser(ctx.userId, async (db) => {
    const r = await db.query("update deal_people set removed_at = now() where id = $1", [p.id]); // RLS: broker, or client for helpers
    if (!r.rowCount) throw forbidden("Only the broker can remove the client");
    await log(db, ctx, p.deal_id, "person.remove", p.user_id, { name: p.name, role: p.role });
  });
  await revokeDoorLinks(p.id);
}

export async function setCanAct(ctx: Ctx, dealPersonId: string, canAct: boolean) {
  const p = await personRow(dealPersonId);
  if (!p || p.role !== "helper") throw notFound("Helper not found");
  await withUser(ctx.userId, async (db) => {
    const r = await db.query("update deal_people set can_act = $2 where id = $1", [p.id, !!canAct]);
    if (!r.rowCount) throw forbidden();
    await log(db, ctx, p.deal_id, "person.permissions", p.user_id, { name: p.name, canAct: !!canAct });
  });
}

/** The person's link, to copy and send by text or another app. Broker only (or the client, for their helpers). */
export async function copyLink(ctx: Ctx, dealPersonId: string) {
  const p = await personRow(dealPersonId);
  if (!p) throw notFound("Person not found");
  await withUser(ctx.userId, async (db) => {
    const a = await access(db, ctx, p.deal_id);
    if (!(a.isBroker || (a.role === "client" && p.role === "helper"))) throw forbidden();
    await log(db, ctx, p.deal_id, "person.copy_link", p.user_id, { name: p.name });
  });
  const token = (await currentDoorToken(p.id)) ?? (await issueDoorLink(p.id));
  return { link: `${env.appUrl}/door/${token}` };
}
