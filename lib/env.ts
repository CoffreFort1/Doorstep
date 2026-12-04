// Server-only configuration. Nothing here is ever sent to the browser.
function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing environment variable ${name}`);
  return v;
}
const isProd = process.env.NODE_ENV === "production";

export const env = {
  isProd,
  // The web app's restricted connection. If DATABASE_URL isn't set, it's built from
  // DATABASE_URL_ADMIN with the doorstep_app user and DB_APP_PASSWORD (Render setup).
  get databaseUrl() {
    if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
    const u = new URL(req("DATABASE_URL_ADMIN"));
    const suffix = u.username.includes(".") ? u.username.slice(u.username.indexOf(".")) : ""; // Supabase pooler: user.projectref
    u.username = `doorstep_app${suffix}`;
    u.password = encodeURIComponent(req("DB_APP_PASSWORD"));
    return u.toString();
  },
  get databaseUrlAdmin() { return req("DATABASE_URL_ADMIN"); },
  get appSecret() {
    const s = req("APP_SECRET");
    if (isProd && s.length < 64) throw new Error("APP_SECRET must be at least 32 random bytes (64 hex chars)");
    return s;
  },
  get appUrl() { return (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000").replace(/\/$/, ""); },
  get storageDir() { return process.env.STORAGE_DIR || "./storage"; },
  get maxUploadBytes() { return Number(process.env.MAX_UPLOAD_MB || 100) * 1024 * 1024; },
  get anthropicKey() { return process.env.ANTHROPIC_API_KEY || ""; },
  get aiMonthlyLimit() { return Number(process.env.AI_MONTHLY_QUESTION_LIMIT || 500); },
  get resendKey() { return process.env.RESEND_API_KEY || ""; },
  get emailFrom() { return process.env.EMAIL_FROM || "Doorstep <no-reply@example.com>"; },
  // Billing (Stripe): one subscription per brokerage, priced per active agent seat.
  get stripeKey() { return process.env.STRIPE_SECRET_KEY || ""; },
  get stripeWebhookSecret() { return process.env.STRIPE_WEBHOOK_SECRET || ""; },
  get stripePricePerAgent() { return process.env.STRIPE_PRICE_PER_AGENT || ""; },
  // Tests only: point the Stripe client at a local fake.
  get stripeApiBase() { return process.env.STRIPE_API_BASE || ""; },
  get billingTrialDays() { return Number(process.env.BILLING_TRIAL_DAYS || 14); },
  get billingGraceDays() { return Number(process.env.BILLING_GRACE_DAYS || 7); },
  // Test playground: simulated Stripe (no account needed). BILLING=off turns billing off there.
  get billingSimulated() { return this.playground && process.env.BILLING !== "off"; },
  // Billing is on once Stripe is fully configured (or simulated in the playground).
  // Until then every brokerage can use Doorstep and sign-up needs the invite code.
  get billingEnabled() { return this.billingSimulated || !!(this.stripeKey && this.stripePricePerAgent && this.stripeWebhookSecret); },
  // Staff console: only these emails can create or use a staff account.
  get staffEmails() {
    const list = (process.env.STAFF_EMAILS || "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (this.playground) list.push("staff@demo.test");
    return list;
  },
  // Staff must use an authenticator app, except in the test playground.
  get requireStaffMfa() { return (process.env.REQUIRE_STAFF_MFA ?? (this.playground ? "false" : "true")) === "true"; },
  get sessionIdleMinutes() { return Number(process.env.SESSION_IDLE_MINUTES || 30); },
  get sessionMaxHours() { return Number(process.env.SESSION_MAX_HOURS || 12); },
  // Clients and helpers stay signed in on a device for this long after entering their code,
  // and are asked for a new code after this many days without a visit.
  get doorSessionDays() { return Number(process.env.DOOR_SESSION_DAYS || 30); },
  get doorIdleDays() { return Number(process.env.DOOR_IDLE_DAYS || 14); },
  // Two-step sign-in is required for the broker in production.
  get requireBrokerMfa() { return (process.env.REQUIRE_BROKER_MFA ?? (isProd ? "true" : "false")) === "true"; },
  // In production a file stays hidden unless a virus scanner actually ran.
  get requireVirusScan() { return (process.env.REQUIRE_VIRUS_SCAN ?? (isProd ? "true" : "false")) === "true"; },
  // Invite code a new brokerage must enter to sign up while billing is off (required in
  // production until Stripe is configured), so only brokerages you've given it to can sign up.
  get signupCode() { return process.env.SIGNUP_CODE || ""; },
  // DocuSign app credentials (one for all of Doorstep; each brokerage connects its own DocuSign account).
  get docusignIntegrationKey() { return process.env.DOCUSIGN_INTEGRATION_KEY || ""; },
  get docusignSecret() { return process.env.DOCUSIGN_SECRET_KEY || ""; },
  // "demo" (developer sandbox, the default) or "production" (after DocuSign's go-live review)
  get docusignEnv() { return process.env.DOCUSIGN_ENV === "production" ? "production" : "demo"; },
  // Tests only: point the sign-in host at a local fake DocuSign.
  get docusignAuthBase() { return process.env.DOCUSIGN_AUTH_BASE || ""; },
  get inlineJobs() { return process.env.INLINE_JOBS === "true"; },
  // Test playground only: shows sent emails (with their sign-in links) inside
  // the app and lists demo accounts. Switches itself off whenever real email
  // is configured, so it can never expose links on a real deployment.
  get playground() { return process.env.PLAYGROUND === "true" && !process.env.RESEND_API_KEY; },
};
