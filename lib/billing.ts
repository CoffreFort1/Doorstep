// Billing: one Stripe subscription per brokerage, priced per active agent seat.
//
//   Sign-up -> owner adds a card in Stripe Checkout -> 14-day free trial -> monthly.
//   Agents join or leave -> the seat count on the subscription follows.
//   Payment fails or subscription ends -> 7 days' grace -> brokerage becomes
//   read-only (brokers can view and download, not change or send). Clients
//   keep full use of their pages throughout.
//
// Like DocuSign, Stripe is the source of truth: Doorstep re-reads the
// subscription from Stripe's API after every webhook, return from Checkout or
// the customer portal, and on a timer. It never trusts the webhook body.
// Billing state lives in columns the web app's database role can't touch.
import { withAdmin, adminPool } from "./db";
import { env } from "./env";
import { HttpError, forbidden } from "./errors";
import * as stripe from "./stripe";
import type { SessionUser } from "./auth";

export type AccessState = "free" | "comped" | "setup" | "trial" | "active" | "grace" | "read_only" | "suspended";
const WRITABLE: AccessState[] = ["free", "comped", "trial", "active", "grace"];
const PROBLEM = ["past_due", "unpaid", "canceled", "incomplete_expired", "paused"];

export interface FirmBilling {
  id: string; name: string; status: string; billing_status: string; comped: boolean;
  stripe_customer_id: string | null; stripe_subscription_id: string | null; stripe_item_id: string | null;
  billed_seats: number | null; trial_ends_at: Date | null; current_period_end: Date | null;
  cancel_at_period_end: boolean; billing_problem_since: Date | null;
}

/** What a brokerage may do right now, from its billing state. Pure, so it's easy to test. */
export function accessOf(f: Pick<FirmBilling, "status" | "billing_status" | "comped" | "billing_problem_since">, billingOn = env.billingEnabled, now = new Date()): {
  state: AccessState; canWrite: boolean; graceEndsAt: Date | null;
} {
  const graceEndsAt = f.billing_problem_since ? new Date(new Date(f.billing_problem_since).getTime() + env.billingGraceDays * 86400_000) : null;
  let state: AccessState;
  if (f.status === "suspended") state = "suspended";
  else if (f.comped) state = "comped";
  else if (!billingOn) state = "free";
  else if (f.billing_status === "trialing") state = "trial";
  else if (f.billing_status === "active") state = "active";
  else if (PROBLEM.includes(f.billing_status)) state = graceEndsAt && now < graceEndsAt ? "grace" : "read_only";
  else state = "setup"; // 'none' or 'incomplete': no card added yet
  return { state, canWrite: WRITABLE.includes(state), graceEndsAt };
}

const FIRM_COLS = `id, name, status, billing_status, comped, stripe_customer_id, stripe_subscription_id, stripe_item_id, billed_seats,
  trial_ends_at, current_period_end, cancel_at_period_end, billing_problem_since`;

export async function getFirmBilling(firmId: string): Promise<FirmBilling> {
  const f = (await adminPool().query(`select ${FIRM_COLS} from firms where id = $1`, [firmId])).rows[0];
  if (!f) throw new HttpError(404, "Brokerage not found");
  return f;
}

export async function activeSeats(firmId: string) {
  return (await adminPool().query(
    "select count(*)::int as n from users where firm_id = $1 and role = 'broker' and disabled_at is null", [firmId])).rows[0].n as number;
}

const isManager = (u: SessionUser) => u.firmRole === "owner" || u.firmRole === "admin";

/** Blocks changes while the brokerage hasn't added a card, or is read-only after the grace period. */
export async function assertCanWrite(firmId: string | null) {
  if (!firmId || !env.billingEnabled) return;
  const a = accessOf(await getFirmBilling(firmId));
  if (a.canWrite) return;
  if (a.state === "setup") throw new HttpError(402, "Add a card to start your free trial before using Doorstep.", "billing_required");
  throw new HttpError(402, "Doorstep is read-only for your brokerage until billing is fixed. You can still view and download everything.", "billing_required");
}

/** Billing summary for the broker's banner and billing page. */
export async function summary(user: SessionUser) {
  if (!user.firmId) throw forbidden();
  const f = await getFirmBilling(user.firmId);
  const a = accessOf(f);
  return {
    enabled: env.billingEnabled, simulated: env.billingSimulated, canManage: isManager(user),
    state: a.state, canWrite: a.canWrite, graceEndsAt: a.graceEndsAt,
    billingStatus: f.billing_status, trialEndsAt: f.trial_ends_at, currentPeriodEnd: f.current_period_end,
    cancelAtPeriodEnd: f.cancel_at_period_end, billedSeats: f.billed_seats, activeSeats: await activeSeats(f.id),
    trialDays: env.billingTrialDays, graceDays: env.billingGraceDays, hasSubscription: !!f.stripe_subscription_id,
  };
}

async function ensureCustomer(f: FirmBilling) {
  if (f.stripe_customer_id) return f.stripe_customer_id;
  const owner = (await adminPool().query(
    "select email from users where firm_id = $1 and firm_role = 'owner' order by created_at limit 1", [f.id])).rows[0];
  const c = await stripe.createCustomer({ email: owner?.email ?? "", name: f.name, firmId: f.id });
  await adminPool().query("update firms set stripe_customer_id = $2 where id = $1 and stripe_customer_id is null", [f.id, c.id]);
  return (await getFirmBilling(f.id)).stripe_customer_id!;
}

/** Starts Stripe Checkout: card up front, free trial the first time, per-agent seats. Returns the URL to send the owner to. */
export async function startCheckout(user: SessionUser) {
  if (!env.billingEnabled) throw new HttpError(400, "Billing isn't turned on on this server");
  if (!isManager(user) || !user.firmId) throw forbidden("Only the owner or an admin can manage billing");
  const f = await getFirmBilling(user.firmId);
  if (["trialing", "active", "past_due", "unpaid", "paused"].includes(f.billing_status) && f.stripe_subscription_id) {
    throw new HttpError(409, "Your brokerage already has a subscription. Use Manage billing to change it.");
  }
  const customer = await ensureCustomer(f);
  const firstTime = !f.stripe_subscription_id; // the free trial is only for a brokerage's first subscription
  const s = await stripe.createCheckoutSession({
    customer, firmId: f.id, seats: await activeSeats(f.id), trialDays: firstTime ? env.billingTrialDays : 0,
    successUrl: `${env.appUrl}/api/billing/return?session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${env.appUrl}/broker/billing?checkout=cancelled`,
  });
  if (!s.url) throw new HttpError(502, "Stripe didn't return a checkout page");
  return { url: s.url };
}

/** Back from Checkout: confirm with Stripe that this session belongs to this brokerage and finished. */
export async function completeCheckout(user: SessionUser, sessionId: string) {
  if (!user.firmId || typeof sessionId !== "string" || !/^[\w-]{6,200}$/.test(sessionId)) throw new HttpError(400, "Invalid checkout session");
  const s = await stripe.getCheckoutSession(sessionId);
  if (s.client_reference_id !== user.firmId) throw forbidden("That checkout belongs to another brokerage");
  if (s.status !== "complete" || !s.subscription) return { completed: false };
  await applySubscription(user.firmId, await stripe.getSubscription(s.subscription));
  return { completed: true };
}

/** Stripe's customer portal: update card, see invoices, cancel. */
export async function portal(user: SessionUser) {
  if (!env.billingEnabled) throw new HttpError(400, "Billing isn't turned on on this server");
  if (!isManager(user) || !user.firmId) throw forbidden("Only the owner or an admin can manage billing");
  const f = await getFirmBilling(user.firmId);
  if (!f.stripe_customer_id) throw new HttpError(409, "Start your free trial first");
  return stripe.createPortalSession(f.stripe_customer_id, `${env.appUrl}/api/billing/portal-return`);
}

/** Copies a subscription (just fetched from Stripe) onto the brokerage. */
export async function applySubscription(firmId: string, sub: stripe.StripeSubscription) {
  await withAdmin(async (db) => {
    const f = (await db.query(`select ${FIRM_COLS} from firms where id = $1 for update`, [firmId])).rows[0] as FirmBilling | undefined;
    if (!f) throw new HttpError(404, "Brokerage not found");
    // Never let one brokerage's subscription land on another.
    const owns = sub.metadata?.firm_id === firmId || (f.stripe_customer_id && sub.customer === f.stripe_customer_id);
    if (!owns) throw new HttpError(409, "That subscription belongs to another brokerage");
    // A late event about an older, ended subscription must not replace a newer one.
    if (f.stripe_subscription_id && f.stripe_subscription_id !== sub.id && ["canceled", "incomplete_expired"].includes(sub.status)) return;
    const item = sub.items?.data?.[0];
    const problem = PROBLEM.includes(sub.status);
    const end = stripe.periodEnd(sub);
    await db.query(
      `update firms set billing_status = $2, stripe_customer_id = coalesce(stripe_customer_id, $3), stripe_subscription_id = $4,
         stripe_item_id = $5, billed_seats = $6, trial_ends_at = $7, current_period_end = $8, cancel_at_period_end = $9,
         billing_problem_since = case when $10 then coalesce(billing_problem_since, now()) else null end, billing_checked_at = now()
       where id = $1`,
      [firmId, sub.status, sub.customer, sub.id, item?.id ?? null, item?.quantity ?? null,
        sub.trial_end ? new Date(sub.trial_end * 1000) : null, end ? new Date(end * 1000) : null, !!sub.cancel_at_period_end, problem]);
  });
}

/** Re-reads the brokerage's subscription from Stripe. */
export async function refreshFirm(firmId: string) {
  const f = await getFirmBilling(firmId);
  if (!f.stripe_subscription_id || !env.billingEnabled) return;
  await applySubscription(firmId, await stripe.getSubscription(f.stripe_subscription_id));
}

/**
 * Keeps the number of paid seats equal to the number of active brokers.
 * Called when an agent joins, is deactivated or reactivated. If Stripe can't
 * be reached, a background job retries.
 */
export async function syncSeats(firmId: string) {
  if (!env.billingEnabled) return;
  const f = await getFirmBilling(firmId);
  if (!f.stripe_subscription_id || !f.stripe_item_id || f.comped) return;
  if (!["trialing", "active", "past_due", "unpaid"].includes(f.billing_status)) return;
  const seats = Math.max(1, await activeSeats(firmId));
  if (seats === f.billed_seats) return;
  try {
    await applySubscription(firmId, await stripe.setSubscriptionSeats(f.stripe_subscription_id, f.stripe_item_id, seats));
  } catch (e) {
    await adminPool().query(
      `insert into jobs(kind, payload, run_after) select 'billing_seats', jsonb_build_object('firmId', $1::text), now() + interval '1 minute'
       where not exists (select 1 from jobs where kind = 'billing_seats' and status in ('queued', 'running') and payload->>'firmId' = $1::text)`, [firmId]);
    console.error("[billing] seat sync failed, will retry:", (e as Error).message);
  }
}
/** Background job version: throws so the job runner retries. */
export async function syncSeatsJob(firmId: string) {
  const f = await getFirmBilling(firmId);
  if (!f.stripe_subscription_id || !f.stripe_item_id || f.comped || !env.billingEnabled) return;
  const seats = Math.max(1, await activeSeats(firmId));
  if (seats !== f.billed_seats) await applySubscription(firmId, await stripe.setSubscriptionSeats(f.stripe_subscription_id, f.stripe_item_id, seats));
}

/** Stripe webhook: verify the signature, skip repeats, then re-check the subscription with Stripe. */
export async function handleWebhook(payload: string, signature: string | null) {
  const event = stripe.verifyWebhook(payload, signature);
  const o = event.data?.object ?? {};
  const subId: string | null =
    event.type.startsWith("customer.subscription.") ? o.id
    : typeof o.subscription === "string" ? o.subscription
    : o.parent?.subscription_details?.subscription ?? null; // invoices, newer API versions
  const customer: string | null = typeof o.customer === "string" ? o.customer : null;
  const hintedFirm: string | null = o.client_reference_id ?? o.metadata?.firm_id ?? null;

  const firm = (await adminPool().query(
    `select id from firms where ($1::text is not null and stripe_subscription_id = $1) or ($2::text is not null and stripe_customer_id = $2)
       or ($3::text is not null and id::text = $3) order by (stripe_subscription_id = $1) desc nulls last limit 1`,
    [subId, customer, hintedFirm && /^[0-9a-f-]{36}$/i.test(hintedFirm) ? hintedFirm : null])).rows[0];
  const fresh = await adminPool().query(
    "insert into stripe_events(id, type, firm_id) values ($1, $2, $3) on conflict (id) do nothing", [event.id, event.type, firm?.id ?? null]);
  if (!fresh.rowCount) return { duplicate: true };
  if (!firm || !subId) return { ignored: true };
  await applySubscription(firm.id, await stripe.getSubscription(subId));
  return { ok: true };
}

/** Worker upkeep: re-check subscriptions not confirmed in the last 12 hours (in case a webhook was missed). */
export async function billingUpkeep() {
  if (!env.billingEnabled) return;
  const due = (await adminPool().query(
    `select id from firms where stripe_subscription_id is not null and status = 'active'
       and (billing_checked_at is null or billing_checked_at < now() - interval '12 hours') limit 50`)).rows;
  for (const f of due) await refreshFirm(f.id).catch((e) => console.error("[billing] refresh failed:", (e as Error).message));
}
