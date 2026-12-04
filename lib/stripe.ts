// Stripe REST API client (the few calls Doorstep makes), using fetch like the DocuSign client.
//
//   customers                 POST /v1/customers
//   checkout                  POST /v1/checkout/sessions, GET /v1/checkout/sessions/{id}
//   subscriptions             GET/POST /v1/subscriptions/{id}
//   customer portal           POST /v1/billing_portal/sessions
//   webhooks                  Stripe-Signature: t=..., v1=HMAC-SHA256(secret, `${t}.${body}`)
//
// In the test playground the same client talks to a simulated Stripe inside
// the app (lib/dev/fake-stripe.ts), so the real code path is exercised.
import crypto from "node:crypto";
import { env } from "./env";
import { HttpError } from "./errors";

export const SIM_KEY = "sk_test_playground_simulated";

function base() {
  if (env.stripeApiBase) return env.stripeApiBase.replace(/\/$/, "");
  if (env.billingSimulated) return `${process.env.DEV_INTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`}/api/dev/stripe`;
  return "https://api.stripe.com";
}
const key = () => (env.billingSimulated && !env.stripeKey ? SIM_KEY : env.stripeKey);

/** Stripe's form encoding: { a: { b: [ { c: 1 } ] } } -> a[b][0][c]=1 */
export function formEncode(obj: Record<string, unknown>, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const name = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => {
      if (item !== null && typeof item === "object") formEncode(item as Record<string, unknown>, `${name}[${i}]`, out);
      else out.append(`${name}[${i}]`, String(item));
    });
    else if (typeof v === "object") formEncode(v as Record<string, unknown>, name, out);
    else out.append(name, String(v));
  }
  return out;
}

export class StripeError extends HttpError {
  constructor(status: number, message: string, public stripeCode?: string) { super(status >= 500 ? 502 : status, message); }
}

async function call<T>(method: "GET" | "POST", path: string, params?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
  const qs = method === "GET" && params ? `?${formEncode(params)}` : "";
  const res = await fetch(`${base()}${path}${qs}`, {
    method,
    headers: {
      Authorization: `Bearer ${key()}`,
      ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: method === "POST" ? formEncode(params ?? {}).toString() : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new StripeError(res.status, `Stripe: ${data?.error?.message || res.status}`, data?.error?.code);
  return data as T;
}

export interface StripeSubscription {
  id: string; customer: string; status: string;
  trial_end: number | null; cancel_at_period_end: boolean; current_period_end?: number;
  metadata?: Record<string, string>;
  items: { data: { id: string; quantity: number; current_period_end?: number; price?: { id: string } }[] };
}
export interface StripeCheckoutSession {
  id: string; url: string | null; status: string | null; customer: string | null;
  subscription: string | null; client_reference_id: string | null; metadata?: Record<string, string>;
}

export const createCustomer = (p: { email: string; name: string; firmId: string }) =>
  call<{ id: string }>("POST", "/v1/customers", { email: p.email, name: p.name, metadata: { firm_id: p.firmId } }, `customer-${p.firmId}`);

export const createCheckoutSession = (p: {
  customer: string; firmId: string; seats: number; trialDays: number; successUrl: string; cancelUrl: string;
}) => call<StripeCheckoutSession>("POST", "/v1/checkout/sessions", {
  mode: "subscription",
  customer: p.customer,
  client_reference_id: p.firmId,
  line_items: [{ price: env.stripePricePerAgent || "price_playground_per_agent", quantity: Math.max(1, p.seats) }],
  payment_method_collection: "always", // card up front, even during the free trial
  subscription_data: { metadata: { firm_id: p.firmId }, ...(p.trialDays > 0 ? { trial_period_days: p.trialDays } : {}) },
  metadata: { firm_id: p.firmId },
  success_url: p.successUrl,
  cancel_url: p.cancelUrl,
});

export const getCheckoutSession = (id: string) => call<StripeCheckoutSession>("GET", `/v1/checkout/sessions/${encodeURIComponent(id)}`);
export const getSubscription = (id: string) => call<StripeSubscription>("GET", `/v1/subscriptions/${encodeURIComponent(id)}`);

export const setSubscriptionSeats = (subId: string, itemId: string, seats: number) =>
  call<StripeSubscription>("POST", `/v1/subscriptions/${encodeURIComponent(subId)}`, {
    items: [{ id: itemId, quantity: Math.max(1, seats) }],
    proration_behavior: "create_prorations",
  });

export const createPortalSession = (customer: string, returnUrl: string) =>
  call<{ url: string }>("POST", "/v1/billing_portal/sessions", { customer, return_url: returnUrl });

/** The renewal date: on the subscription in older API versions, on each item in newer ones. */
export const periodEnd = (s: StripeSubscription) => s.items?.data?.[0]?.current_period_end ?? s.current_period_end ?? null;

/**
 * Checks a webhook really came from Stripe (signed with STRIPE_WEBHOOK_SECRET, within 5 minutes).
 * Doorstep still never trusts the event body: it only uses it to know which subscription to re-check.
 */
export function verifyWebhook(payload: string, header: string | null, secret = env.stripeWebhookSecret, now = Date.now()) {
  if (!secret) throw new HttpError(503, "Stripe webhooks are not configured");
  const parts = Object.fromEntries((header ?? "").split(",").map((p) => p.split("=", 2) as [string, string]).filter((p) => p.length === 2)) as Record<string, string>;
  const sigs = (header ?? "").split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  const t = Number(parts.t);
  if (!t || !sigs.length) throw new HttpError(400, "Missing Stripe signature");
  if (Math.abs(now / 1000 - t) > 300) throw new HttpError(400, "Stripe signature is too old");
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  const ok = sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
  if (!ok) throw new HttpError(400, "Stripe signature doesn't match");
  return JSON.parse(payload) as { id: string; type: string; data: { object: Record<string, any> } };
}

export const dashboardUrl = (kind: "customers" | "subscriptions", id: string) =>
  `https://dashboard.stripe.com/${env.stripeKey.startsWith("sk_live_") ? "" : "test/"}${kind}/${id}`;
