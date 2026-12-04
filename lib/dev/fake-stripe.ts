// TEST PLAYGROUND (and tests) ONLY: a simulated Stripe, so billing can be tried
// without a Stripe account. It answers the API calls lib/stripe.ts makes and
// shows simple "checkout" and "customer portal" pages, including buttons to
// simulate a failed payment or a cancellation.
// The web route only serves it when env.playground is on; on a real server it does nothing.
// State is kept in a small JSON file next to stored files, so it survives restarts.
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { env } from "../env";
import { esc } from "../html";
import { adminPool } from "../db";
import { SIM_KEY } from "../stripe";

interface Sub { id: string; customer: string; status: string; trial_end: number | null; cancel_at_period_end: boolean; metadata: Record<string, string>; item: { id: string; quantity: number; price: string; current_period_end: number } }
interface Session { id: string; customer: string; client_reference_id: string; metadata: Record<string, string>; quantity: number; price: string; trialDays: number; success_url: string; cancel_url: string; status: "open" | "complete" | "expired"; subscription: string | null }
interface State { n: number; customers: Record<string, { id: string; email: string; name: string; metadata: Record<string, string> }>; sessions: Record<string, Session>; subs: Record<string, Sub>; portals: Record<string, { customer: string; return_url: string }> }

const file = () => path.join(path.resolve(env.storageDir), "playground-stripe.json");
function load(): State {
  try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return { n: 0, customers: {}, sessions: {}, subs: {}, portals: {} }; }
}
function save(s: State) { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(s), { mode: 0o600 }); }
const id = (s: State, prefix: string) => `${prefix}_sim_${Date.now().toString(36)}${++s.n}`;
const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;

function subJson(x: Sub) {
  return { id: x.id, object: "subscription", customer: x.customer, status: x.status, trial_end: x.trial_end, cancel_at_period_end: x.cancel_at_period_end,
    metadata: x.metadata, items: { data: [{ id: x.item.id, quantity: x.item.quantity, current_period_end: x.item.current_period_end, price: { id: x.item.price } }] } };
}
const sessionJson = (x: Session) => ({ id: x.id, object: "checkout.session", url: `${env.appUrl}/api/dev/stripe/checkout/${x.id}`, status: x.status,
  customer: x.customer, subscription: x.subscription, client_reference_id: x.client_reference_id, metadata: x.metadata });
const err = (status: number, message: string, code = "resource_missing") => ({ status, body: { error: { message, code } } });

/** Creates a subscription directly (playground seed and tests). */
export function createSimSubscription(p: { firmId: string; email: string; name: string; seats: number; trialDays: number }) {
  const s = load();
  const customer = id(s, "cus");
  s.customers[customer] = { id: customer, email: p.email, name: p.name, metadata: { firm_id: p.firmId } };
  const sub: Sub = { id: id(s, "sub"), customer, status: p.trialDays > 0 ? "trialing" : "active", trial_end: p.trialDays > 0 ? now() + p.trialDays * DAY : null,
    cancel_at_period_end: false, metadata: { firm_id: p.firmId },
    item: { id: id(s, "si"), quantity: p.seats, price: "price_playground_per_agent", current_period_end: now() + (p.trialDays || 30) * DAY } };
  s.subs[sub.id] = sub; save(s);
  return subJson(sub);
}

/** Finishes a checkout as if the card was accepted (the checkout page's button; tests). Returns the success URL. */
export function simCompleteCheckout(sessionId: string) {
  const s = load();
  const x = s.sessions[sessionId];
  if (!x || x.status !== "open") throw new Error("No open checkout session");
  const sub: Sub = { id: id(s, "sub"), customer: x.customer, status: x.trialDays > 0 ? "trialing" : "active",
    trial_end: x.trialDays > 0 ? now() + x.trialDays * DAY : null, cancel_at_period_end: false, metadata: { firm_id: x.metadata.firm_id || x.client_reference_id },
    item: { id: id(s, "si"), quantity: x.quantity, price: x.price, current_period_end: now() + (x.trialDays || 30) * DAY } };
  s.subs[sub.id] = sub; x.status = "complete"; x.subscription = sub.id; save(s);
  return x.success_url.replace("{CHECKOUT_SESSION_ID}", x.id);
}
/** Changes a simulated subscription (portal buttons; tests). */
export function simUpdateSubscription(subId: string, patch: Partial<Pick<Sub, "status" | "cancel_at_period_end" | "trial_end">>) {
  const s = load();
  const x = s.subs[subId];
  if (!x) throw new Error("No such subscription");
  Object.assign(x, patch); save(s);
  return subJson(x);
}
export const simSubscription = (subId: string) => { const x = load().subs[subId]; return x ? subJson(x) : null; };

/** The Stripe API, as far as Doorstep uses it. `path` is what follows /v1/. */
export function fakeStripeApi(method: string, p: string[], auth: string | null, form: URLSearchParams): { status: number; body: unknown } {
  if (auth !== `Bearer ${SIM_KEY}` && !(process.env.NODE_ENV === "test" && auth?.startsWith("Bearer sk_test_"))) return err(401, "Invalid API key", "api_key_invalid");
  const s = load();
  const f = (k: string) => form.get(k);
  const [res, rid, sub2] = p;
  if (method === "POST" && res === "customers" && !rid) {
    const c = { id: id(s, "cus"), email: f("email") ?? "", name: f("name") ?? "", metadata: { firm_id: f("metadata[firm_id]") ?? "" } };
    s.customers[c.id] = c; save(s); return { status: 200, body: c };
  }
  if (res === "checkout" && rid === "sessions") {
    if (method === "POST" && !sub2) {
      if (!s.customers[f("customer") ?? ""]) return err(400, "No such customer");
      const x: Session = { id: id(s, "cs"), customer: f("customer")!, client_reference_id: f("client_reference_id") ?? "", metadata: { firm_id: f("metadata[firm_id]") ?? "" },
        quantity: Number(f("line_items[0][quantity]") || 1), price: f("line_items[0][price]") ?? "", trialDays: Number(f("subscription_data[trial_period_days]") || 0),
        success_url: f("success_url") ?? "", cancel_url: f("cancel_url") ?? "", status: "open", subscription: null };
      s.sessions[x.id] = x; save(s); return { status: 200, body: sessionJson(x) };
    }
    if (method === "GET" && sub2) { const x = s.sessions[sub2]; return x ? { status: 200, body: sessionJson(x) } : err(404, "No such checkout session"); }
  }
  if (res === "subscriptions" && rid) {
    const x = s.subs[rid];
    if (!x) return err(404, `No such subscription: '${rid}'`);
    if (method === "GET") return { status: 200, body: subJson(x) };
    if (method === "POST") {
      if (f("items[0][id]") === x.item.id && f("items[0][quantity]")) x.item.quantity = Number(f("items[0][quantity]"));
      if (f("cancel_at_period_end")) x.cancel_at_period_end = f("cancel_at_period_end") === "true";
      save(s); return { status: 200, body: subJson(x) };
    }
  }
  if (method === "POST" && res === "billing_portal" && rid === "sessions") {
    if (!s.customers[f("customer") ?? ""]) return err(400, "No such customer");
    const pid = id(s, "bps"); s.portals[pid] = { customer: f("customer")!, return_url: f("return_url") ?? env.appUrl }; save(s);
    return { status: 200, body: { id: pid, url: `${env.appUrl}/api/dev/stripe/portal/${pid}` } };
  }
  return err(404, "Unrecognized request URL");
}

// --- Pages the browser sees -------------------------------------------------------
const page = (title: string, body: string) => new NextResponse(
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
  <style>body{font:18px/1.5 system-ui;margin:0;background:#f6f9fc;color:#1a1f36}.bar{background:#ffce00;padding:10px 16px;font-weight:700}
  main{max-width:560px;margin:24px auto;padding:0 16px}.card{background:#fff;border:1px solid #e3e8ee;border-radius:10px;padding:20px;margin:14px 0}
  button{font:inherit;font-weight:700;border:0;border-radius:8px;padding:12px 18px;margin:4px 6px 4px 0;cursor:pointer}.go{background:#635bff;color:#fff}.no{background:#e3e8ee}.bad{background:#fde2e1;color:#a41c1c}
  .muted{color:#697386;font-size:15px}input{font:inherit;padding:10px;border:1px solid #cfd7df;border-radius:8px;width:100%;box-sizing:border-box}</style></head>
  <body><div class="bar">Simulated Stripe (test playground). No real card is charged. Real Stripe looks different.</div><main>${body}</main></body></html>`,
  { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
const back = (u: string) => NextResponse.redirect(u, 303);
function safeReturn(u: string) {
  try { const x = new URL(u); return x.origin === new URL(env.appUrl).origin ? x.toString() : env.appUrl; } catch { return env.appUrl; }
}

export async function fakeStripePage(method: string, p: string[], form: URLSearchParams | null) {
  if (!env.playground) return new NextResponse("Not found", { status: 404 });
  const s = load();
  const [kind, pid] = p;
  if (kind === "checkout") {
    const x = s.sessions[pid];
    if (!x || x.status !== "open") return page("Checkout", `<div class="card"><h2>This checkout has expired</h2><a href="${esc(env.appUrl)}/broker/billing">Back to Doorstep</a></div>`);
    if (method === "POST") {
      if (form?.get("action") !== "pay") { x.status = "expired"; save(s); return back(safeReturn(x.cancel_url)); }
      return back(safeReturn(simCompleteCheckout(x.id)));
    }
    const c = s.customers[x.customer];
    return page("Checkout", `<div class="card"><p class="muted">Subscribe to</p><h2 style="margin:0">Doorstep, per agent</h2>
      <p>${x.quantity} agent seat${x.quantity === 1 ? "" : "s"} · ${esc(c?.name ?? "")}</p>
      ${x.trialDays ? `<p><b>${x.trialDays}-day free trial.</b> Your card is charged after the trial unless you cancel.</p>` : "<p>Charged today, then monthly.</p>"}
      <form method="post"><label class="muted">Card (simulated)</label><input value="4242 4242 4242 4242   12/34   123" readonly>
      <p><button class="go" name="action" value="pay">${x.trialDays ? "Start free trial" : "Subscribe"}</button><button class="no" name="action" value="cancel">Cancel</button></p></form></div>`);
  }
  if (kind === "portal") {
    const portal = s.portals[pid];
    if (!portal) return page("Billing", `<div class="card"><h2>This link has expired</h2><a href="${esc(env.appUrl)}/broker/billing">Back to Doorstep</a></div>`);
    const sub = Object.values(s.subs).filter((x) => x.customer === portal.customer).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
    if (method === "POST" && sub) {
      const a = form?.get("action");
      if (a === "fail") sub.status = "past_due";
      else if (a === "fix") { sub.status = "active"; sub.trial_end = null; }
      else if (a === "end_trial") { sub.status = "active"; sub.trial_end = null; }
      else if (a === "cancel_later") sub.cancel_at_period_end = true;
      else if (a === "resume") sub.cancel_at_period_end = false;
      else if (a === "cancel_now") { sub.status = "canceled"; sub.cancel_at_period_end = false; }
      else if (a === "unpaid_long") {
        sub.status = "unpaid"; save(s);
        // Pretend payment has been failing for longer than the grace period, so read-only mode can be tried now.
        await adminPool().query("update firms set billing_status = 'unpaid', billing_problem_since = now() - make_interval(days => $2), billing_checked_at = now() where stripe_subscription_id = $1",
          [sub.id, env.billingGraceDays + 1]);
      }
      save(s);
      if (a === "back") return back(safeReturn(portal.return_url));
    }
    const c = s.customers[portal.customer];
    const status = sub ? `${sub.status}${sub.cancel_at_period_end ? " (cancels at period end)" : ""}` : "no subscription";
    const btn = (action: string, label: string, cls = "no") => `<button class="${cls}" name="action" value="${action}">${label}</button>`;
    return page("Billing", `<div class="card"><p class="muted">${esc(c?.name ?? "")} · billing portal</p>
      <h2 style="margin:0">Status: ${esc(status)}</h2>
      ${sub ? `<p>${sub.item.quantity} agent seat${sub.item.quantity === 1 ? "" : "s"} · card ending 4242</p>` : ""}
      <form method="post">
        <p>${btn("back", "Return to Doorstep", "go")}</p>
        ${sub ? `<p class="muted">Simulate what can happen with a real subscription:</p><p>
        ${sub.status === "trialing" ? btn("end_trial", "End trial now (first payment succeeds)") : ""}
        ${btn("fail", "Payment fails", "bad")}${btn("unpaid_long", `Unpaid for ${env.billingGraceDays + 1} days (read-only)`, "bad")}
        ${btn("fix", "Update card, payment succeeds")}
        ${sub.cancel_at_period_end ? btn("resume", "Don't cancel") : btn("cancel_later", "Cancel at end of period")}
        ${btn("cancel_now", "Cancel now", "bad")}</p>` : ""}
      </form></div>`);
  }
  return new NextResponse("Not found", { status: 404 });
}
