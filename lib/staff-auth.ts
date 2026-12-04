// Sign-in for Doorstep staff (you and your team), separate from broker accounts.
//
//  - Only emails listed in STAFF_EMAILS can create or use a staff account.
//    Removing an email from the list locks that person out at their next click.
//  - Accounts are created from an emailed one-time link (no default passwords).
//  - Password + authenticator code (required except in the test playground).
//  - Own cookie, short idle timeout (30 minutes), 8 hours at most.
import { withAdmin } from "./db";
import { env } from "./env";
import { hashPassword, verifyPassword, randomToken, sha256, newTotpSecret, verifyTotp, encryptString, decryptString } from "./crypto";
import { HttpError, badRequest, unauthorized } from "./errors";
import { checkRate, countRate, validatePassword } from "./auth";
import { sendEmail } from "./adapters/email";

export const STAFF_COOKIE = "ds_staff";
const IDLE_MINUTES = 30, MAX_HOURS = 8;

export interface StaffUser { id: string; email: string; name: string; totpEnabled: boolean; sessionId: string; mfaPassed: boolean }

const norm = (e: string) => String(e ?? "").trim().toLowerCase();
const listed = (email: string) => env.staffEmails.includes(norm(email));

async function newSession(staffId: string, mfaPassed: boolean, ip?: string | null, ua?: string | null) {
  const token = randomToken();
  await withAdmin(async (db) => {
    await db.query(
      `insert into staff_sessions(staff_id, token_hash, mfa_passed, expires_at, ip, user_agent) values ($1, $2, $3, now() + make_interval(hours => $4), $5, $6)`,
      [staffId, sha256(token), mfaPassed, MAX_HOURS, ip ?? null, ua?.slice(0, 300) ?? null]);
    await db.query("update staff_users set last_sign_in_at = now() where id = $1", [staffId]);
  });
  return token;
}

export async function staffLogin(email: string, password: string, ip?: string | null, ua?: string | null) {
  email = norm(email);
  const key = `staff|${email}|${ip}`;
  checkRate(key, 5);
  const u = await withAdmin(async (db) => (await db.query(
    "select id, password_hash, totp_enabled, disabled_at from staff_users where email = $1", [email])).rows[0]);
  if (!u || u.disabled_at || !listed(email) || !verifyPassword(password, u.password_hash)) {
    countRate(key);
    throw new HttpError(401, "Email or password is incorrect");
  }
  const token = await newSession(u.id, !u.totp_enabled, ip, ua);
  return { token, mfaRequired: !!u.totp_enabled };
}

export async function staffVerifyMfa(token: string, code: string) {
  const key = `staffmfa|${sha256(token)}`;
  checkRate(key, 5);
  await withAdmin(async (db) => {
    const r = (await db.query(
      `select s.id, u.totp_secret from staff_sessions s join staff_users u on u.id = s.staff_id
       where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()`, [sha256(token)])).rows[0];
    if (!r?.totp_secret) throw unauthorized();
    if (!verifyTotp(decryptString(r.totp_secret), code)) { countRate(key); throw new HttpError(401, "That code is not right"); }
    await db.query("update staff_sessions set mfa_passed = true, last_seen_at = now() where id = $1", [r.id]);
  });
}

export async function getStaffUser(token: string | undefined): Promise<StaffUser | null> {
  if (!token) return null;
  return withAdmin(async (db) => {
    const r = (await db.query(
      `select s.id as session_id, s.mfa_passed, s.last_seen_at, u.id, u.email, u.name, u.totp_enabled
       from staff_sessions s join staff_users u on u.id = s.staff_id
       where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and u.disabled_at is null
         and s.last_seen_at > now() - make_interval(mins => $2)`, [sha256(token), IDLE_MINUTES])).rows[0];
    if (!r || !listed(r.email)) return null;
    if (Date.now() - new Date(r.last_seen_at).getTime() > 60_000) await db.query("update staff_sessions set last_seen_at = now() where id = $1", [r.session_id]);
    return { id: r.id, email: r.email, name: r.name, totpEnabled: r.totp_enabled, sessionId: r.session_id, mfaPassed: r.mfa_passed };
  });
}

export async function staffLogout(token: string) {
  await withAdmin((db) => db.query("update staff_sessions set revoked_at = now() where token_hash = $1", [sha256(token)]));
}

/** Emails a one-time link to create (or reset) a staff account. Says nothing about whether the email is listed. */
export async function requestStaffLink(email: string, ip?: string | null) {
  email = norm(email);
  const key = `stafflink|${ip}`;
  checkRate(key, 5); countRate(key);
  if (!listed(email)) return;
  const exists = await withAdmin(async (db) => (await db.query("select 1 from staff_users where email = $1", [email])).rowCount);
  const kind = exists ? "reset" : "setup";
  const token = randomToken();
  await withAdmin((db) => db.query(
    "insert into staff_tokens(email, kind, token_hash, expires_at) values ($1, $2, $3, now() + interval '30 minutes')", [email, kind, sha256(token)]));
  await sendEmail({ to: email, subject: exists ? "Reset your Doorstep staff password" : "Set up your Doorstep staff account",
    text: `${exists ? "Choose a new password for" : "Create"} your Doorstep staff account (link valid for 30 minutes):\n${env.appUrl}/staff/setup/${token}\n\nIf you did not ask for this, ignore this email.` });
}

export async function staffLinkInfo(token: string) {
  const r = await withAdmin(async (db) => (await db.query(
    "select email, kind from staff_tokens where token_hash = $1 and used_at is null and expires_at > now()", [sha256(token)])).rows[0]);
  if (!r || !listed(r.email)) throw new HttpError(404, "This link has expired or was already used");
  return r as { email: string; kind: "setup" | "reset" };
}

export async function useStaffLink(token: string, input: { name?: string; password: string }, ip?: string | null, ua?: string | null) {
  validatePassword(input.password);
  if (input.password.length < 12) throw badRequest("Staff passwords must be at least 12 characters");
  const staffId = await withAdmin(async (db) => {
    const t = (await db.query(
      "update staff_tokens set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning email, kind", [sha256(token)])).rows[0];
    if (!t || !listed(t.email)) throw new HttpError(400, "This link has expired or was already used");
    if (t.kind === "setup") {
      if (!input.name?.trim()) throw badRequest("Enter your name");
      return (await db.query("insert into staff_users(email, name, password_hash) values ($1, $2, $3) on conflict (email) do nothing returning id",
        [t.email, input.name.trim(), hashPassword(input.password)])).rows[0]?.id
        ?? (() => { throw badRequest("That staff account already exists. Ask for a password reset link instead."); })();
    }
    const u = (await db.query("update staff_users set password_hash = $2 where email = $1 returning id, totp_enabled", [t.email, hashPassword(input.password)])).rows[0];
    await db.query("update staff_sessions set revoked_at = now() where staff_id = $1 and revoked_at is null", [u.id]);
    return u.id as string;
  });
  const u = await withAdmin(async (db) => (await db.query("select totp_enabled from staff_users where id = $1", [staffId])).rows[0]);
  return { token: await newSession(staffId, !u.totp_enabled, ip, ua), mfaRequired: !!u.totp_enabled };
}

// --- Authenticator app ---------------------------------------------------------
const pending = new Map<string, { secret: string; until: number }>();
export function staffTotpBegin(u: StaffUser) {
  const secret = newTotpSecret();
  pending.set(u.id, { secret, until: Date.now() + 10 * 60_000 });
  return { secret, otpauthUrl: `otpauth://totp/${encodeURIComponent(`Doorstep staff:${u.email}`)}?secret=${secret}&issuer=Doorstep&digits=6&period=30` };
}
export async function staffTotpConfirm(u: StaffUser, code: string) {
  const p = pending.get(u.id);
  if (!p || p.until < Date.now()) throw badRequest("Setup expired. Start again.");
  if (!verifyTotp(p.secret, code)) throw badRequest("That code is not right. Check your phone's clock and try again.");
  pending.delete(u.id);
  await withAdmin(async (db) => {
    await db.query("update staff_users set totp_secret = $2, totp_enabled = true where id = $1", [u.id, encryptString(p.secret)]);
    // Other sessions were opened without the code: sign them out.
    await db.query("update staff_sessions set revoked_at = now() where staff_id = $1 and id <> $2 and revoked_at is null", [u.id, u.sessionId]);
    await db.query("update staff_sessions set mfa_passed = true where id = $1", [u.sessionId]);
  });
}

/** Playground seed only: a ready-made staff account. */
export async function createStaffUserDirect(email: string, name: string, password: string) {
  await withAdmin((db) => db.query("insert into staff_users(email, name, password_hash) values ($1, $2, $3) on conflict (email) do nothing",
    [norm(email), name, hashPassword(password)]));
}
