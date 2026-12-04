// Billing, end to end against a fake Stripe: trial with card up front, per-agent
// seats, payment problems, grace period then read-only, and webhooks that are
// verified and never trusted.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetDb, scenario, expectStatus, addAgent } from "./helpers";
import { startFakeStripe, signedEvent } from "./fake-stripe";
import { closePools, adminPool, withUser } from "../lib/db";
import { createFirmWithOwner, getSessionUser, login } from "../lib/auth";
import * as billing from "../lib/billing";
import { verifyWebhook } from "../lib/stripe";
import { simCompleteCheckout, simUpdateSubscription, simSubscription, createSimSubscription } from "../lib/dev/fake-stripe";
import * as deals from "../lib/services/deals";
import * as team from "../lib/services/team";

const WHSEC = "whsec_test_secret";
let fake: Awaited<ReturnType<typeof startFakeStripe>>;
let s: Awaited<ReturnType<typeof scenario>>;
let owner: NonNullable<Awaited<ReturnType<typeof getSessionUser>>>;
let firmId = "";
let subId = "";
let n = 0;
const user = async (email: string, password: string) => (await getSessionUser((await login(email, password)).token))!;
const firm = () => billing.getFirmBilling(firmId);
const event = (type: string, object: object) => signedEvent(WHSEC, { id: `evt_${++n}_${Date.now()}`, type, data: { object } });

beforeAll(async () => {
  fake = await startFakeStripe();
  Object.assign(process.env, { STRIPE_SECRET_KEY: "sk_test_doorstep", STRIPE_PRICE_PER_AGENT: "price_test_agent", STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_API_BASE: fake.base });
  await resetDb();
  s = await scenario(); // these brokerages were created after billing existed: they need a card too
  const f = await createFirmWithOwner({ firmName: "Trailhead Realty", email: "tara@trailhead.test", name: "Tara Owner", password: "broker-password-9" });
  firmId = f.firmId;
  owner = await user("tara@trailhead.test", "broker-password-9");
});
afterAll(async () => {
  for (const k of ["STRIPE_SECRET_KEY", "STRIPE_PRICE_PER_AGENT", "STRIPE_WEBHOOK_SECRET", "STRIPE_API_BASE"]) delete process.env[k];
  await fake.close(); await closePools();
});

describe("Who may do what, by billing state", () => {
  const f = (o: Partial<{ status: string; billing_status: string; comped: boolean; billing_problem_since: Date | null }>) =>
    ({ status: "active", billing_status: "none", comped: false, billing_problem_since: null, ...o });
  const days = (d: number) => new Date(Date.now() - d * 86400_000);
  it("maps each state to full use or read-only", () => {
    expect(billing.accessOf(f({}), false).state).toBe("free");
    expect(billing.accessOf(f({}), true)).toMatchObject({ state: "setup", canWrite: false });
    expect(billing.accessOf(f({ billing_status: "trialing" }), true)).toMatchObject({ state: "trial", canWrite: true });
    expect(billing.accessOf(f({ billing_status: "active" }), true)).toMatchObject({ state: "active", canWrite: true });
    expect(billing.accessOf(f({ billing_status: "past_due", billing_problem_since: days(6) }), true)).toMatchObject({ state: "grace", canWrite: true });
    expect(billing.accessOf(f({ billing_status: "past_due", billing_problem_since: days(8) }), true)).toMatchObject({ state: "read_only", canWrite: false });
    expect(billing.accessOf(f({ billing_status: "canceled", billing_problem_since: days(8) }), true).state).toBe("read_only");
    expect(billing.accessOf(f({ billing_status: "canceled", billing_problem_since: days(30), comped: true }), true)).toMatchObject({ state: "comped", canWrite: true });
    expect(billing.accessOf(f({ status: "suspended", billing_status: "active" }), true)).toMatchObject({ state: "suspended", canWrite: false });
  });
});

describe("Starting the free trial", () => {
  it("a new brokerage can't change anything until a card is added", async () => {
    expect((await billing.summary(owner)).state).toBe("setup");
    await expectStatus(billing.assertCanWrite(firmId), 402);
  });

  it("only the owner or an admin can start checkout; the trial is 14 days with the card up front", async () => {
    await expectStatus(billing.startCheckout(await user("marco@ruiz.test", "agent-password-1")), 403);
    const { url } = await billing.startCheckout(owner);
    const sessionId = url.split("/").pop()!;
    const f = await firm();
    expect(f.stripe_customer_id).toMatch(/^cus_/);
    // Coming back without paying changes nothing.
    expect(await billing.completeCheckout(owner, sessionId)).toEqual({ completed: false });
    simCompleteCheckout(sessionId);
    // Another brokerage can't claim this checkout.
    await expectStatus(billing.completeCheckout(await user("olivia@otherside.test", "broker-password-3"), sessionId), 403);
    expect(await billing.completeCheckout(owner, sessionId)).toEqual({ completed: true });
    const after = await firm();
    subId = after.stripe_subscription_id!;
    expect(after.billing_status).toBe("trialing");
    expect(after.billed_seats).toBe(1);
    const trialDays = (new Date(after.trial_ends_at!).getTime() - Date.now()) / 86400_000;
    expect(trialDays).toBeGreaterThan(13.9);
    expect(trialDays).toBeLessThan(14.1);
    await billing.assertCanWrite(firmId);
    await expectStatus(billing.startCheckout(owner), 409); // no second subscription
  });

  it("brokers can never mark their own brokerage as paid", async () => {
    await expect(withUser(owner.id, (db) => db.query("update firms set billing_status = 'active', comped = true where id = $1", [firmId])))
      .rejects.toThrow(/permission denied/);
    await expect(withUser(owner.id, (db) => db.query("select billing_status from firms where id = $1", [firmId]))).rejects.toThrow(/permission denied/);
  });
});

describe("Seats follow the team", () => {
  it("adding, deactivating and reactivating agents updates the paid seats", async () => {
    const agent = await addAgent(firmId, owner.id, "ana@trailhead.test", "Ana Agent");
    await billing.syncSeats(firmId);
    expect((await firm()).billed_seats).toBe(2);
    expect(simSubscription(subId)!.items.data[0].quantity).toBe(2);
    await team.updateMember({ userId: owner.id }, agent.userId, { active: false });
    await billing.syncSeats(firmId);
    expect((await firm()).billed_seats).toBe(1);
    await team.updateMember({ userId: owner.id }, agent.userId, { active: true });
    await billing.syncSeats(firmId);
    expect(simSubscription(subId)!.items.data[0].quantity).toBe(2);
  });
});

describe("Stripe webhooks", () => {
  it("rejects events that aren't signed with the webhook secret, or are too old", async () => {
    const e = event("customer.subscription.updated", { id: subId });
    await expectStatus(billing.handleWebhook(e.payload, e.header.replace(/v1=./, "v1=0")), 400);
    await expectStatus(billing.handleWebhook(e.payload, null), 400);
    const old = signedEvent(WHSEC, { id: "evt_old", type: "x", data: { object: {} } }, Math.floor(Date.now() / 1000) - 3600);
    expect(() => verifyWebhook(old.payload, old.header, WHSEC)).toThrow(/too old/);
  });

  it("re-reads the subscription from Stripe instead of trusting the event, and ignores repeats", async () => {
    simUpdateSubscription(subId, { status: "past_due" });
    // The event body claims everything is fine; Stripe says the payment failed.
    const e = event("customer.subscription.updated", { id: subId, status: "active", customer: "cus_forged" });
    expect(await billing.handleWebhook(e.payload, e.header)).toEqual({ ok: true });
    const f = await firm();
    expect(f.billing_status).toBe("past_due");
    expect(f.billing_problem_since).not.toBeNull();
    expect(billing.accessOf(f).state).toBe("grace");
    await billing.assertCanWrite(firmId); // still allowed during the grace period
    expect(await billing.handleWebhook(e.payload, e.header)).toEqual({ duplicate: true });
  });

  it("finds the brokerage from invoice events too", async () => {
    simUpdateSubscription(subId, { status: "active", trial_end: null });
    const e = event("invoice.paid", { id: "in_1", customer: (await firm()).stripe_customer_id, parent: { subscription_details: { subscription: subId } } });
    await billing.handleWebhook(e.payload, e.header);
    const f = await firm();
    expect(f.billing_status).toBe("active");
    expect(f.billing_problem_since).toBeNull();
  });
});

describe("Read-only after the grace period", () => {
  it("after 7 days unpaid, brokers can still read but not change anything; clients are unaffected", async () => {
    simUpdateSubscription(subId, { status: "unpaid" });
    await billing.refreshFirm(firmId);
    await adminPool().query("update firms set billing_problem_since = now() - interval '8 days' where id = $1", [firmId]);
    expect((await billing.summary(owner)).state).toBe("read_only");
    await expectStatus(billing.assertCanWrite(firmId), 402);
    expect(Array.isArray(await deals.listDeals({ userId: owner.id }))).toBe(true); // reading still works
    // The owner can still reach Stripe to fix it.
    expect((await billing.portal(owner)).url).toMatch(/\/portal\/bps_/);
  });

  it("paying again unlocks everything at once", async () => {
    simUpdateSubscription(subId, { status: "active" });
    await billing.refreshFirm(firmId);
    const f = await firm();
    expect(billing.accessOf(f).state).toBe("active");
    expect(f.billing_problem_since).toBeNull();
  });

  it("after cancelling, the owner restarts without a second free trial, and a late event about the old subscription changes nothing", async () => {
    simUpdateSubscription(subId, { status: "canceled" });
    await billing.refreshFirm(firmId);
    const { url } = await billing.startCheckout(owner);
    simCompleteCheckout(url.split("/").pop()!);
    await billing.completeCheckout(owner, url.split("/").pop()!);
    const f = await firm();
    expect(f.stripe_subscription_id).not.toBe(subId);
    expect(f.billing_status).toBe("active"); // no trial the second time
    const late = event("customer.subscription.deleted", { id: subId, customer: f.stripe_customer_id });
    await billing.handleWebhook(late.payload, late.header);
    expect((await firm()).billing_status).toBe("active");
  });
});

describe("Brokerages are kept apart", () => {
  it("one brokerage's subscription can't be applied to another", async () => {
    const other = createSimSubscription({ firmId: s.otherFirmId, email: "olivia@otherside.test", name: "Otherside", seats: 1, trialDays: 0 });
    await expectStatus(billing.applySubscription(firmId, other as never), 409);
  });
});
