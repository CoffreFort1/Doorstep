// Server-only configuration. Nothing here is ever sent to the browser.
function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing environment variable ${name}`);
  return v;
}
const isProd = process.env.NODE_ENV === "production";

export const env = {
  isProd,
  get databaseUrl() { return req("DATABASE_URL"); },
  get databaseUrlAdmin() { return req("DATABASE_URL_ADMIN"); },
  get appSecret() {
    const s = req("APP_SECRET");
    if (isProd && s.length < 64) throw new Error("APP_SECRET must be at least 32 random bytes (64 hex chars)");
    return s;
  },
  get appUrl() { return process.env.APP_URL || "http://localhost:3000"; },
  get storageDir() { return process.env.STORAGE_DIR || "./storage"; },
  get maxUploadBytes() { return Number(process.env.MAX_UPLOAD_MB || 100) * 1024 * 1024; },
  get anthropicKey() { return process.env.ANTHROPIC_API_KEY || ""; },
  get aiMonthlyLimit() { return Number(process.env.AI_MONTHLY_QUESTION_LIMIT || 500); },
  get resendKey() { return process.env.RESEND_API_KEY || ""; },
  get emailFrom() { return process.env.EMAIL_FROM || "Doorstep <no-reply@example.com>"; },
  get stripeKey() { return process.env.STRIPE_SECRET_KEY || ""; },
  get stripeWebhookSecret() { return process.env.STRIPE_WEBHOOK_SECRET || ""; },
  get stripePricePerDeal() { return process.env.STRIPE_PRICE_PER_DEAL || ""; },
  get stripePriceMonthly() { return process.env.STRIPE_PRICE_MONTHLY || ""; },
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
  // One-time key needed to create the broker account at /setup?key=... (required in production),
  // so nobody else can claim a freshly deployed Doorstep.
  get setupKey() { return process.env.SETUP_KEY || ""; },
  get inlineJobs() { return process.env.INLINE_JOBS === "true"; },
  // Test playground only: shows sent emails (with their sign-in links) inside
  // the app and lists demo accounts. Switches itself off whenever real email
  // is configured, so it can never expose links on a real deployment.
  get playground() { return process.env.PLAYGROUND === "true" && !process.env.RESEND_API_KEY; },
};
