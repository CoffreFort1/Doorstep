// Every API endpoint, in one table. Each handler is marked:
//   pub    - anyone (sign-in steps, health, webhooks)
//   any    - any signed-in person (broker, client or helper)
//   broker - the broker only (and, in production, only with two-step sign-in on)
//   staff  - Doorstep staff only (staff console; separate accounts and cookie)
// While a brokerage hasn't added a card, or is read-only after billing problems,
// its brokers can still read everything but every change is refused (see dispatch).
// Services run as the signed-in person, so Postgres row-level security
// applies to every query.
import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import * as auth from "@/lib/auth";
import { currentUser, clientIp, sessionCookie, staffCookie, checkOrigin, errorResponse } from "@/lib/http";
import { badRequest, forbidden, HttpError } from "@/lib/errors";
import { env } from "@/lib/env";
import { playgroundMailbox } from "@/lib/adapters/email";
import { withUser } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import * as deals from "@/lib/services/deals";
import * as people from "@/lib/services/people";
import * as docs from "@/lib/services/documents";
import * as checklist from "@/lib/services/checklist";
import * as talk from "@/lib/services/conversation";
import * as door from "@/lib/services/door";
import * as askSvc from "@/lib/services/ask";
import * as team from "@/lib/services/team";
import * as signing from "@/lib/services/signing";
import * as billing from "@/lib/billing";
import * as staffAuth from "@/lib/staff-auth";
import * as staff from "@/lib/services/staff";
import type { StaffUser } from "@/lib/staff-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = Record<string, string>;
interface Call { req: NextRequest; p: Params; user: SessionUser; ctx: { userId: string; ip: string | null }; body: () => Promise<any> }
type Handler = (c: Call) => Promise<unknown>;
type PublicHandler = (c: Omit<Call, "user" | "ctx">) => Promise<unknown>;
type Access = "pub" | "any" | "broker" | "broker-setup" | "staff" | "staff-setup";
interface StaffCall { req: NextRequest; p: Params; staff: StaffUser; ctx: staff.StaffCtx; body: () => Promise<any> }
type StaffHandler = (c: StaffCall) => Promise<unknown>;
interface Route { method: string; pattern: string; access: Access; handler: Handler | PublicHandler | StaffHandler }
const routes: Route[] = [];
const pub = (m: string, p: string, h: PublicHandler) => routes.push({ method: m, pattern: p, access: "pub", handler: h });
const any = (m: string, p: string, h: Handler) => routes.push({ method: m, pattern: p, access: "any", handler: h });
const broker = (m: string, p: string, h: Handler) => routes.push({ method: m, pattern: p, access: "broker", handler: h });
// Broker routes that stay open before two-step sign-in is set up (so it can be set up).
const brokerSetup = (m: string, p: string, h: Handler) => routes.push({ method: m, pattern: p, access: "broker-setup", handler: h });
const staffOnly = (m: string, p: string, h: StaffHandler) => routes.push({ method: m, pattern: p, access: "staff", handler: h });
// Staff routes open before the authenticator app is set up (so it can be set up).
const staffSetup = (m: string, p: string, h: StaffHandler) => routes.push({ method: m, pattern: p, access: "staff-setup", handler: h });

// Changes that stay allowed while a brokerage is read-only for billing: they only read
// (opening a document is a POST that mints a link), or they reduce what's billed.
const ALLOWED_WHEN_READ_ONLY = new Set([
  "POST docs/:id/link", "POST people/:id/link", "POST deals/:dealId/ask", "POST signatures/:id/refresh", "POST signatures/:id/sign",
  "POST auth/logout-all", "PATCH team/members/:id", "DELETE team/invites/:id", "DELETE docusign",
]);

const ua = (req: NextRequest) => req.headers.get("user-agent");
const sessionToken = async () => (await cookies()).get(auth.SESSION_COOKIE)?.value;
const staffToken = async () => (await cookies()).get(staffAuth.STAFF_COOKIE)?.value;

// --- Health and playground ------------------------------------------------------
pub("GET", "health", async () => ({ ok: true }));
pub("GET", "playground", async () => {
  if (!env.playground) return { enabled: false };
  return { enabled: true, brokerEmail: "dana@demo.test", agentEmail: "marco@demo.test", staffEmail: "staff@demo.test", password: "demo-password-1",
    signupCode: env.billingEnabled ? null : env.signupCode || null, billingSimulated: env.billingSimulated };
});
pub("GET", "playground/mailbox", async () => {
  if (!env.playground) throw new HttpError(404, "Not found");
  return playgroundMailbox();
});

// --- Brokerage sign-up, agent invitations and broker sign-in ------------------------
// Once billing is on, anyone can sign up (they add a card before using Doorstep).
// Until then, an invite code limits sign-ups to brokerages you've chosen.
const signupCodeRequired = () => !env.billingEnabled && (env.isProd || !!env.signupCode);
pub("GET", "signup", async () => ({ codeRequired: signupCodeRequired(), billing: env.billingEnabled, trialDays: env.billingTrialDays }));
pub("POST", "signup", async ({ req, body }) => {
  const b = await body();
  if (signupCodeRequired() && !env.signupCode) throw new HttpError(403, "Sign-ups are closed on this server");
  if (signupCodeRequired()) {
    const a = Buffer.from(String(b.code ?? "").trim()), k = Buffer.from(env.signupCode);
    if (a.length !== k.length || !(await import("node:crypto")).timingSafeEqual(a, k)) throw new HttpError(403, "That invite code isn't right");
  }
  await auth.createFirmWithOwner(b);
  const { token } = await auth.login(b.email, b.password, clientIp(req), ua(req));
  return sessionCookie(NextResponse.json({ ok: true }), token, "broker");
});
pub("GET", "join/:token", async ({ p }) => auth.getBrokerInvite(p.token));
pub("POST", "join/:token", async ({ req, p, body }) => {
  const token = await auth.acceptBrokerInvite(p.token, await body(), clientIp(req), ua(req));
  const joined = await auth.getSessionUser(token);
  if (joined?.firmId) await billing.syncSeats(joined.firmId); // one more paid seat
  return sessionCookie(NextResponse.json({ ok: true }), token, "broker");
});
pub("POST", "auth/login", async ({ req, body }) => {
  const b = await body();
  const { token, mfaRequired } = await auth.login(b.email ?? "", b.password ?? "", clientIp(req), ua(req));
  return sessionCookie(NextResponse.json({ ok: true, mfaRequired }), token, "broker");
});
pub("POST", "auth/mfa", async ({ body }) => {
  const token = await sessionToken();
  if (!token) throw new HttpError(401, "Please sign in");
  await auth.verifyMfa(token, (await body()).code ?? "");
  return { ok: true };
});
pub("POST", "auth/logout", async () => {
  const token = await sessionToken();
  if (token) await auth.logout(token);
  return sessionCookie(NextResponse.json({ ok: true }), null);
});
pub("POST", "auth/magic-link", async ({ body }) => { await auth.requestMagicLink((await body()).email ?? ""); return { ok: true }; });
pub("GET", "auth/magic/:token", async ({ req, p }) => {
  try {
    const { token, mfaRequired } = await auth.consumeMagicLink(p.token, clientIp(req), ua(req));
    return sessionCookie(NextResponse.redirect(new URL(mfaRequired ? "/login?step=mfa" : "/broker", env.appUrl)), token, "broker");
  } catch {
    return NextResponse.redirect(new URL("/login?error=link", env.appUrl));
  }
});
pub("POST", "auth/reset-request", async ({ body }) => { await auth.requestPasswordReset((await body()).email ?? ""); return { ok: true }; });
pub("POST", "auth/reset", async ({ body }) => { const b = await body(); await auth.resetPassword(b.token, b.password); return { ok: true }; });

// --- Client and helper "front door" -----------------------------------------------
pub("GET", "door/:token", async ({ p }) => {
  const info = await auth.doorInfo(p.token);
  const me = await auth.getSessionUser(await sessionToken());
  const { userId, ...rest } = info;
  return { ...rest, signedIn: me?.id === userId && me.kind === "door" };
});
pub("POST", "door/:token/code", async ({ p }) => auth.sendDoorCode(p.token));
pub("POST", "door/:token/verify", async ({ req, p, body }) => {
  const { token, dealId } = await auth.verifyDoorCode(p.token, (await body()).code ?? "", clientIp(req), ua(req));
  return sessionCookie(NextResponse.json({ ok: true, dealId }), token, "door");
});

// --- DocuSign return pages and webhook ------------------------------------------------
// DocuSign sends the person's browser back here; we confirm the real status with DocuSign.
async function userOrLogin(req: NextRequest) {
  const u = await auth.getSessionUser(await sessionToken());
  return u && u.mfaPassed ? u : null;
}
pub("GET", "docusign/callback", async ({ req }) => {
  const u = await userOrLogin(req);
  if (!u) return NextResponse.redirect(new URL("/login?next=/broker/team", env.appUrl));
  const sp = req.nextUrl.searchParams;
  try {
    if (sp.get("error")) throw new Error(sp.get("error_description") || sp.get("error") || "cancelled");
    await signing.connectCallback({ userId: u.id, ip: clientIp(req) }, sp.get("code") ?? "", sp.get("state") ?? "");
    return NextResponse.redirect(new URL("/broker/team?docusign=connected", env.appUrl));
  } catch (e) {
    return NextResponse.redirect(new URL(`/broker/team?docusign=error&message=${encodeURIComponent((e as Error).message).slice(0, 300)}`, env.appUrl));
  }
});
pub("GET", "docusign/sent/:id", async ({ req, p }) => {
  const u = await userOrLogin(req);
  if (!u) return NextResponse.redirect(new URL("/login", env.appUrl));
  const event = req.nextUrl.searchParams.get("event") ?? "";
  const dealId = await withUser(u.id, async (db) => (await db.query("select deal_id from signature_requests where id = $1", [p.id])).rows[0]?.deal_id);
  if (!dealId) return NextResponse.redirect(new URL("/broker", env.appUrl));
  const status = await signing.refreshRequest(p.id).catch(() => "unknown");
  return NextResponse.redirect(new URL(`/broker/deals/${dealId}?signing=${status === "sent" || status === "delivered" ? "sent" : event === "save" || status === "draft" ? "saved" : status}`, env.appUrl));
});
pub("GET", "docusign/signed/:id", async ({ req, p }) => {
  const u = await userOrLogin(req);
  if (!u) return NextResponse.redirect(new URL("/signed-out", env.appUrl));
  const event = (req.nextUrl.searchParams.get("event") ?? "").replace(/[^a-z_]/g, "");
  const dealId = await withUser(u.id, async (db) => (await db.query("select deal_id from signature_requests where id = $1", [p.id])).rows[0]?.deal_id);
  if (!dealId) return NextResponse.redirect(new URL("/my", env.appUrl));
  await signing.refreshRequest(p.id).catch(() => {});
  const { runInlineJobs } = await import("@/lib/services/jobs");
  await runInlineJobs();
  return NextResponse.redirect(new URL(`/my/${dealId}?signed=${event || "back"}`, env.appUrl));
});
pub("POST", "docusign/webhook/:id/:token", async ({ p }) => { await signing.webhook(p.id, p.token); return { ok: true }; });

// --- Billing (Stripe) -------------------------------------------------------------------
// Back from Stripe Checkout / the customer portal: confirm with Stripe, then show the billing page.
pub("GET", "billing/return", async ({ req }) => {
  const u = await userOrLogin(req);
  if (!u) return NextResponse.redirect(new URL("/login?next=/broker/billing", env.appUrl));
  try {
    const r = await billing.completeCheckout(u, req.nextUrl.searchParams.get("session_id") ?? "");
    return NextResponse.redirect(new URL(`/broker/billing?checkout=${r.completed ? "done" : "pending"}`, env.appUrl));
  } catch (e) {
    return NextResponse.redirect(new URL(`/broker/billing?checkout=error&message=${encodeURIComponent((e as Error).message).slice(0, 300)}`, env.appUrl));
  }
});
pub("GET", "billing/portal-return", async ({ req }) => {
  const u = await userOrLogin(req);
  if (!u) return NextResponse.redirect(new URL("/login?next=/broker/billing", env.appUrl));
  if (u.firmId) { await billing.refreshFirm(u.firmId).catch(() => {}); await billing.syncSeats(u.firmId); }
  return NextResponse.redirect(new URL("/broker/billing", env.appUrl));
});
// Stripe's servers call this; the signature is checked and the subscription re-read from Stripe.
pub("POST", "billing/webhook", async ({ req }) => billing.handleWebhook(await req.text(), req.headers.get("stripe-signature")));

// --- Staff console sign-in ------------------------------------------------------------
pub("POST", "staff/login", async ({ req, body }) => {
  const b = await body();
  const { token, mfaRequired } = await staffAuth.staffLogin(b.email ?? "", b.password ?? "", clientIp(req), ua(req));
  return staffCookie(NextResponse.json({ ok: true, mfaRequired }), token);
});
pub("POST", "staff/mfa", async ({ body }) => {
  const t = await staffToken();
  if (!t) throw new HttpError(401, "Please sign in", "staff_unauthenticated");
  await staffAuth.staffVerifyMfa(t, (await body()).code ?? "");
  return { ok: true };
});
pub("POST", "staff/logout", async () => {
  const t = await staffToken();
  if (t) await staffAuth.staffLogout(t);
  return staffCookie(NextResponse.json({ ok: true }), null);
});
pub("POST", "staff/link", async ({ req, body }) => { await staffAuth.requestStaffLink((await body()).email ?? "", clientIp(req)); return { ok: true }; });
pub("GET", "staff/link/:token", async ({ p }) => staffAuth.staffLinkInfo(p.token));
pub("POST", "staff/link/:token", async ({ req, p, body }) => {
  const { token, mfaRequired } = await staffAuth.useStaffLink(p.token, await body(), clientIp(req), ua(req));
  return staffCookie(NextResponse.json({ ok: true, mfaRequired }), token);
});
staffSetup("GET", "staff/me", async ({ staff: s }) => ({ id: s.id, email: s.email, name: s.name, totpEnabled: s.totpEnabled, mfaRequired: env.requireStaffMfa }));
staffSetup("POST", "staff/totp/setup", async ({ staff: s }) => staffAuth.staffTotpBegin(s));
staffSetup("POST", "staff/totp/enable", async ({ staff: s, body }) => { await staffAuth.staffTotpConfirm(s, (await body()).code ?? ""); return { ok: true }; });
staffOnly("GET", "staff/firms", async ({ req }) => staff.listFirms(req.nextUrl.searchParams.get("q") ?? "", req.nextUrl.searchParams.get("state") ?? ""));
staffOnly("GET", "staff/firms/:id", async ({ p }) => staff.getFirm(p.id));
staffOnly("POST", "staff/firms/:id/suspend", async ({ ctx, p, body }) => { await staff.suspend(ctx, p.id, (await body()).reason); return { ok: true }; });
staffOnly("POST", "staff/firms/:id/unsuspend", async ({ ctx, p, body }) => { await staff.unsuspend(ctx, p.id, (await body()).reason); return { ok: true }; });
staffOnly("POST", "staff/firms/:id/comp", async ({ ctx, p, body }) => { await staff.setComped(ctx, p.id, true, (await body()).reason); return { ok: true }; });
staffOnly("POST", "staff/firms/:id/uncomp", async ({ ctx, p, body }) => { await staff.setComped(ctx, p.id, false, (await body()).reason); return { ok: true }; });
staffOnly("POST", "staff/firms/:id/refresh", async ({ ctx, p }) => { await staff.refreshBilling(ctx, p.id); return { ok: true }; });
staffOnly("GET", "staff/audit", async () => staff.staffAuditRecent());

// --- Anyone signed in -----------------------------------------------------------------
any("GET", "me", async ({ user }) => {
  const extra = await withUser(user.id, async (db) => (await db.query(
    "select u.phone, f.name as firm, f.phone as firm_phone from users u left join firms f on f.id = u.firm_id where u.id = $1", [user.id])).rows[0]);
  return { id: user.id, email: user.email, name: user.name, role: user.role, firmRole: user.firmRole, totpEnabled: user.totpEnabled, mfaRequired: env.requireBrokerMfa, ...extra };
});
any("POST", "auth/logout-all", async ({ user }) => { await auth.logoutAll(user.id); return sessionCookie(NextResponse.json({ ok: true }), null); });
any("GET", "doors", ({ ctx }) => door.myDoors(ctx));
any("GET", "doors/:dealId", ({ ctx, p }) => door.getDoor(ctx, p.dealId));
any("POST", "deals/:dealId/ask", async ({ ctx, p, body }) => askSvc.ask(ctx, p.dealId, (await body()).question));
any("GET", "deals/:dealId/messages", ({ ctx, p, req }) => talk.listMessages(ctx, p.dealId, req.nextUrl.searchParams.get("after") ?? undefined));
any("POST", "deals/:dealId/messages", async ({ ctx, p, body }) => talk.sendMessage(ctx, p.dealId, (await body()).text));
any("POST", "deals/:dealId/docs", async ({ ctx, p, req }) => {
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Choose a file or take a photo");
  const s = (k: string) => (form.get(k) as string) || undefined;
  return docs.uploadDocument(ctx, p.dealId, {
    fileName: file.name, data: Buffer.from(await file.arrayBuffer()),
    section: s("section"), note: s("note"), title: s("title"), replacesId: s("replaces") ?? null, itemId: s("itemId") ?? null,
  });
});
any("POST", "deals/:dealId/people", async ({ ctx, p, body }) => people.addPerson(ctx, p.dealId, await body()));
any("POST", "people/:id/resend", ({ ctx, p }) => people.resendLink(ctx, p.id));
any("POST", "people/:id/link", ({ ctx, p }) => people.copyLink(ctx, p.id));
any("DELETE", "people/:id", async ({ ctx, p }) => { await people.removePerson(ctx, p.id); return { ok: true }; });
any("PATCH", "people/:id", async ({ ctx, p, body }) => { await people.setCanAct(ctx, p.id, !!(await body()).canAct); return { ok: true }; });
any("POST", "items/:id/done", async ({ ctx, p, body }) => { await checklist.setDone(ctx, p.id, (await body()).done !== false); return { ok: true }; });
any("POST", "docs/:id/link", async ({ ctx, p, body }) => docs.openLink(ctx, p.id, !!(await body().catch(() => ({}))).inline));
any("GET", "docs/:id/comments", ({ ctx, p }) => talk.listComments(ctx, p.id));
any("POST", "docs/:id/comments", async ({ ctx, p, body }) => talk.addComment(ctx, p.id, await body()));
any("GET", "deals/:dealId/signatures", ({ ctx, p }) => signing.listForDeal(ctx, p.dealId));
any("POST", "signatures/:id/sign", ({ ctx, p }) => signing.signingUrl(ctx, p.id));
any("GET", "file/:token", async ({ ctx, p }) => {
  const f = await docs.serveLink(ctx, p.token);
  const ext = { "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg" }[f.mime] ?? "";
  const name = (f.name + (f.name.toLowerCase().endsWith(ext) ? "" : ext)).replace(/[^\w.\- ()]/g, "_");
  const inlineOk = f.inline && /^(application\/pdf|image\/(png|jpeg))$/.test(f.mime);
  return new NextResponse(new Uint8Array(f.bytes), { headers: {
    "Content-Type": f.mime, "Content-Disposition": `${inlineOk ? "inline" : "attachment"}; filename="${name}"`,
    "Cache-Control": "private, no-store", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff",
  } });
});

// --- Broker only -------------------------------------------------------------------
brokerSetup("POST", "auth/password", async ({ user, body }) => { const b = await body(); await auth.changePassword(user.id, b.current, b.next, user.sessionId); return { ok: true }; });
brokerSetup("POST", "auth/totp/setup", async ({ user }) => auth.beginTotpSetup(user));
brokerSetup("POST", "auth/totp/enable", async ({ user, body }) => { await auth.confirmTotpSetup(user.id, (await body()).code ?? ""); return { ok: true }; });
brokerSetup("POST", "auth/totp/disable", async ({ user, body }) => { await auth.disableTotp(user.id, (await body()).code ?? ""); return { ok: true }; });
brokerSetup("PATCH", "me", async ({ user, body }) => {
  const b = await body();
  if (b.name !== undefined && !String(b.name).trim()) throw badRequest("Enter your name");
  await withUser(user.id, (db) => db.query("update users set name = coalesce($2, name), phone = coalesce($3, phone) where id = $1",
    [user.id, b.name?.trim() ?? null, b.phone?.trim() ?? null]));
  return { ok: true };
});
broker("GET", "billing", ({ user }) => billing.summary(user));
broker("POST", "billing/checkout", ({ user }) => billing.startCheckout(user));
broker("POST", "billing/portal", ({ user }) => billing.portal(user));
broker("GET", "docusign", ({ ctx }) => signing.connectionStatus(ctx));
broker("POST", "docusign/connect", ({ ctx }) => signing.connectStart(ctx));
broker("DELETE", "docusign", async ({ ctx }) => { await signing.disconnect(ctx); return { ok: true }; });
broker("POST", "docs/:id/sign", async ({ ctx, p, body }) => signing.createRequest(ctx, p.id, await body()));
broker("POST", "signatures/:id/sender", ({ ctx, p }) => signing.reopenSender(ctx, p.id));
broker("POST", "signatures/:id/cancel", async ({ ctx, p }) => { await signing.cancelRequest(ctx, p.id); return { ok: true }; });
broker("POST", "signatures/:id/refresh", async ({ ctx, p }) => {
  await withUser(ctx.userId, async (db) => { if (!(await db.query("select 1 from signature_requests where id = $1", [p.id])).rowCount) throw new HttpError(404, "Not found"); });
  return { status: await signing.refreshRequest(p.id) };
});
broker("GET", "deals", ({ ctx, req }) => deals.listDeals(ctx, req.nextUrl.searchParams.get("scope") === "mine" ? "mine" : "all"));
broker("GET", "team", ({ ctx }) => team.getTeam(ctx));
broker("PATCH", "team", async ({ ctx, body }) => { await team.updateFirm(ctx, await body()); return { ok: true }; });
broker("POST", "team/invites", async ({ ctx, body }) => team.inviteAgent(ctx, await body()));
broker("DELETE", "team/invites/:id", async ({ ctx, p }) => { await team.revokeInvite(ctx, p.id); return { ok: true }; });
broker("PATCH", "team/members/:id", async ({ ctx, p, body, user }) => {
  await team.updateMember(ctx, p.id, await body());
  if (user.firmId) await billing.syncSeats(user.firmId); // deactivating or reactivating changes the paid seats
  return { ok: true };
});
broker("POST", "deals", async ({ ctx, body }) => deals.createDeal(ctx, await body()));
broker("GET", "templates", async () => Object.entries(deals.TEMPLATES).map(([id, t]) => ({ id, label: t.label, steps: t.items.length })));
broker("GET", "deals/:dealId", ({ ctx, p }) => deals.getDealForBroker(ctx, p.dealId));
broker("PATCH", "deals/:dealId", async ({ ctx, p, body }) => { await deals.updateDeal(ctx, p.dealId, await body()); return { ok: true }; });
broker("GET", "deals/:dealId/activity.csv", async ({ ctx, p }) => new NextResponse(await deals.exportActivityCsv(ctx, p.dealId), {
  headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="activity-${p.dealId}.csv"` } }));
broker("POST", "deals/:dealId/items", async ({ ctx, p, body }) => checklist.addItem(ctx, p.dealId, await body()));
broker("PATCH", "items/:id", async ({ ctx, p, body }) => { await checklist.updateItem(ctx, p.id, await body()); return { ok: true }; });
broker("DELETE", "items/:id", async ({ ctx, p }) => { await checklist.deleteItem(ctx, p.id); return { ok: true }; });
broker("PATCH", "docs/:id", async ({ ctx, p, body }) => { await docs.updateDocument(ctx, p.id, await body()); return { ok: true }; });
broker("DELETE", "docs/:id", async ({ ctx, p }) => { await docs.deleteDocument(ctx, p.id); return { ok: true }; });
broker("POST", "comments/:id/resolve", async ({ ctx, p, body }) => { await talk.resolveComment(ctx, p.id, (await body()).resolved !== false); return { ok: true }; });

// --- Dispatcher -------------------------------------------------------------------------
function match(pattern: string, path: string[]): Params | null {
  const parts = pattern.split("/");
  if (parts.length !== path.length) return null;
  const params: Params = {};
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(":")) params[parts[i].slice(1)] = decodeURIComponent(path[i]);
    else if (parts[i] !== path[i]) return null;
  }
  return params;
}

async function dispatch(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  try {
    const { path } = await params;
    // Test playground only: simulated DocuSign (does nothing unless PLAYGROUND=true).
    if (path[0] === "dev" && path[1] === "docusign" && env.playground) {
      const fake = await import("@/lib/dev/fake-docusign");
      if (path[2] === "view") {
        const form = req.method === "POST" ? new URLSearchParams(await req.text()) : null;
        return await fake.fakeView(req.method, path.slice(3), req.nextUrl.searchParams, form);
      }
      const text = req.method === "GET" ? "" : await req.text();
      return await fake.fakeApi(req.method, path.slice(2), req.headers.get("authorization"), text ? JSON.parse(text) : {}, req.nextUrl.searchParams);
    }
    // Test playground only: simulated Stripe (does nothing unless PLAYGROUND=true).
    if (path[0] === "dev" && path[1] === "stripe" && env.playground) {
      const fake = await import("@/lib/dev/fake-stripe");
      if (path[2] === "v1") {
        const form = new URLSearchParams(req.method === "GET" ? req.nextUrl.search : await req.text());
        const r = fake.fakeStripeApi(req.method, path.slice(3), req.headers.get("authorization"), form);
        return NextResponse.json(r.body, { status: r.status });
      }
      return await fake.fakeStripePage(req.method, path.slice(2), req.method === "POST" ? new URLSearchParams(await req.text()) : null);
    }
    const candidates = routes.map((r) => ({ r, p: match(r.pattern, path) })).filter((x) => x.p);
    if (!candidates.length) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const hit = candidates.find((x) => x.r.method === req.method);
    if (!hit) return NextResponse.json({ error: "Method not allowed" }, { status: 405 });
    checkOrigin(req);
    const body = async () => {
      const text = await req.text();
      if (!text) return {};
      try { return JSON.parse(text); } catch { throw badRequest("Invalid JSON"); }
    };
    let out: unknown;
    if (hit.r.access === "pub") {
      out = await (hit.r.handler as PublicHandler)({ req, p: hit.p!, body });
    } else if (hit.r.access === "staff" || hit.r.access === "staff-setup") {
      const s = await staffAuth.getStaffUser(await staffToken());
      if (!s) throw new HttpError(401, "Please sign in", "staff_unauthenticated");
      if (!s.mfaPassed) throw new HttpError(401, "Enter the code from your authenticator app", "staff_mfa_required");
      if (hit.r.access === "staff" && env.requireStaffMfa && !s.totpEnabled) throw new HttpError(403, "Set up your authenticator app to continue", "staff_mfa_setup_required");
      out = await (hit.r.handler as StaffHandler)({ req, p: hit.p!, staff: s, ctx: { staff: s, ip: clientIp(req) }, body });
    } else {
      const user = await currentUser();
      if (hit.r.access !== "any") {
        if (user.role !== "broker" || user.kind !== "broker") throw forbidden("Only the broker can do this");
        if (hit.r.access === "broker" && env.requireBrokerMfa && !user.totpEnabled) {
          throw new HttpError(403, "Turn on two-step sign-in to continue", "mfa_setup_required");
        }
      }
      // Billing: a brokerage without a card, or read-only after the grace period, can't change anything.
      if (user.kind === "broker" && !["GET", "HEAD"].includes(req.method) && hit.r.access !== "broker-setup"
          && !hit.r.pattern.startsWith("billing") && !ALLOWED_WHEN_READ_ONLY.has(`${req.method} ${hit.r.pattern}`)) {
        await billing.assertCanWrite(user.firmId);
      }
      out = await (hit.r.handler as Handler)({ req, p: hit.p!, user, ctx: { userId: user.id, ip: clientIp(req) }, body });
    }
    if (out instanceof Response) return out;
    return NextResponse.json(out ?? { ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}

export { dispatch as GET, dispatch as POST, dispatch as PATCH, dispatch as DELETE };
