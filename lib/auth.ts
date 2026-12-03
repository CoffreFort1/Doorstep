// Sign-in for Doorstep.
//
// Broker: email + password, two-step codes (required in production), short
//   idle timeout, sign out everywhere.
// Clients and helpers: no passwords. Each person has a personal "door link".
//   Opening it asks for a 6-digit code sent to their email; once entered,
//   that device stays signed in (DOOR_SESSION_DAYS). The broker can cancel a
//   link at any time, which also signs that person out of that deal.
//
// This module is the only web code that touches users, sessions and door
// links directly (through the owner connection).
import crypto from "node:crypto";
import { withAdmin } from "./db";
import { env } from "./env";
import {
  hashPassword, verifyPassword, randomToken, sha256,
  newTotpSecret, verifyTotp, encryptString, decryptString,
} from "./crypto";
import { HttpError, badRequest, unauthorized } from "./errors";
import { sendEmail } from "./adapters/email";

export const SESSION_COOKIE = "ds_session";

export interface SessionUser {
  id: string; email: string; name: string; role: "broker" | "person";
  totpEnabled: boolean; sessionId: string; mfaPassed: boolean; kind: "broker" | "door";
}

const normEmail = (e: string) => e.trim().toLowerCase();
const validEmail = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

function validatePassword(pw: string) {
  if (typeof pw !== "string" || pw.length < 10) throw badRequest("Password must be at least 10 characters");
  if (pw.length > 200) throw badRequest("Password is too long");
}

// --- Brute-force protection (per process; use Redis when running several web machines)
const attempts = new Map<string, { n: number; until: number }>();
function checkRate(key: string, max = 8) {
  const a = attempts.get(key);
  if (a && a.n >= max && a.until > Date.now()) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
}
function countRate(key: string) {
  const a = attempts.get(key);
  attempts.set(key, { n: a && a.until > Date.now() ? a.n + 1 : 1, until: Date.now() + 15 * 60_000 });
}

async function newSession(userId: string, kind: "broker" | "door", mfaPassed: boolean, ip?: string | null, ua?: string | null) {
  const token = randomToken();
  const hours = kind === "broker" ? env.sessionMaxHours : env.doorSessionDays * 24;
  await withAdmin((db) => db.query(
    `insert into sessions(user_id, kind, token_hash, mfa_passed, expires_at, ip, user_agent)
     values ($1, $2, $3, $4, now() + make_interval(hours => $5), $6, $7)`,
    [userId, kind, sha256(token), mfaPassed, hours, ip ?? null, ua?.slice(0, 300) ?? null]));
  return token;
}

// --- Broker -------------------------------------------------------------------
export async function brokerExists() {
  return withAdmin(async (db) => !!(await db.query("select 1 from users where role = 'broker'")).rowCount);
}

/** First-run setup: creates the one broker account. Refused once a broker exists. */
export async function createBroker(input: { email: string; name: string; password: string; firm?: string; phone?: string }) {
  validatePassword(input.password);
  const email = normEmail(input.email ?? "");
  if (!validEmail(email)) throw badRequest("Enter a valid email address");
  if (!input.name?.trim()) throw badRequest("Enter your name");
  return withAdmin(async (db) => {
    if ((await db.query("select 1 from users where role = 'broker'")).rowCount) throw new HttpError(403, "This Doorstep already has a broker. Sign in instead.");
    if ((await db.query("select 1 from users where email = $1", [email])).rowCount) throw badRequest("That email is already used by a client");
    const r = await db.query(
      "insert into users(email, name, firm, phone, role, password_hash) values ($1, $2, $3, $4, 'broker', $5) returning id",
      [email, input.name.trim(), input.firm?.trim() || null, input.phone?.trim() || null, hashPassword(input.password)]);
    return r.rows[0].id as string;
  });
}

export async function login(email: string, password: string, ip?: string | null, ua?: string | null) {
  email = normEmail(email);
  const key = `${email}|${ip}`;
  checkRate(key);
  const user = await withAdmin(async (db) =>
    (await db.query("select id, password_hash, totp_enabled, disabled_at, role from users where email = $1", [email])).rows[0]);
  if (!user || user.role !== "broker" || user.disabled_at || !verifyPassword(password, user.password_hash)) {
    countRate(key);
    throw new HttpError(401, "Email or password is incorrect");
  }
  attempts.delete(key);
  const token = await newSession(user.id, "broker", !user.totp_enabled, ip, ua);
  return { token, mfaRequired: !!user.totp_enabled };
}

export async function verifyMfa(sessionToken: string, code: string) {
  const key = `mfa|${sha256(sessionToken)}`;
  checkRate(key);
  return withAdmin(async (db) => {
    const row = (await db.query(
      `select s.id, u.totp_secret from sessions s join users u on u.id = s.user_id
       where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()`, [sha256(sessionToken)])).rows[0];
    if (!row?.totp_secret) throw unauthorized();
    if (!verifyTotp(decryptString(row.totp_secret), code)) { countRate(key); throw new HttpError(401, "That code is not right"); }
    await db.query("update sessions set mfa_passed = true, last_seen_at = now() where id = $1", [row.id]);
  });
}

export async function getSessionUser(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  return withAdmin(async (db) => {
    const row = (await db.query(
      `select s.id as session_id, s.kind, s.mfa_passed, s.last_seen_at, u.id, u.email, u.name, u.role, u.totp_enabled
       from sessions s join users u on u.id = s.user_id
       where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and u.disabled_at is null
         and s.last_seen_at > now() - case when s.kind = 'broker' then make_interval(mins => $2) else make_interval(days => $3) end`,
      [sha256(token), env.sessionIdleMinutes, env.doorIdleDays])).rows[0];
    if (!row) return null;
    if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
      await db.query("update sessions set last_seen_at = now() where id = $1", [row.session_id]);
    }
    return { id: row.id, email: row.email, name: row.name, role: row.role, totpEnabled: row.totp_enabled,
      sessionId: row.session_id, mfaPassed: row.mfa_passed, kind: row.kind };
  });
}

export async function logout(token: string) {
  await withAdmin((db) => db.query("update sessions set revoked_at = now() where token_hash = $1", [sha256(token)]));
}
export async function logoutAll(userId: string) {
  await withAdmin((db) => db.query("update sessions set revoked_at = now() where user_id = $1 and revoked_at is null", [userId]));
}

// --- Broker magic link and password reset -----------------------------------
async function issueBrokerToken(email: string, kind: "password_reset" | "magic_link", minutes: number) {
  email = normEmail(email);
  const token = randomToken();
  const ok = await withAdmin(async (db) => {
    const u = (await db.query("select id from users where email = $1 and role = 'broker' and disabled_at is null", [email])).rows[0];
    if (!u) return false;
    await db.query(
      `insert into auth_tokens(user_id, email, kind, token_hash, expires_at) values ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
      [u.id, email, kind, sha256(token), minutes]);
    return true;
  });
  return ok ? token : null; // never reveal whether the email exists
}

export async function requestMagicLink(email: string) {
  const token = await issueBrokerToken(email, "magic_link", 15);
  if (token) await sendEmail({ to: normEmail(email), subject: "Your Doorstep sign-in link",
    text: `Sign in to Doorstep (link valid for 15 minutes):\n${env.appUrl}/api/auth/magic/${token}\n\nIf you did not ask for this, ignore this email.` });
}
export async function requestPasswordReset(email: string) {
  const token = await issueBrokerToken(email, "password_reset", 30);
  if (token) await sendEmail({ to: normEmail(email), subject: "Reset your Doorstep password",
    text: `Choose a new password (link valid for 30 minutes):\n${env.appUrl}/reset/${token}\n\nIf you did not ask for this, ignore this email.` });
}

async function consumeToken(token: string, kind: string) {
  return withAdmin(async (db) => {
    const r = await db.query(
      `update auth_tokens set used_at = now() where token_hash = $1 and kind = $2 and used_at is null and expires_at > now() returning user_id`,
      [sha256(token), kind]);
    if (!r.rowCount) throw new HttpError(400, "This link has expired or was already used");
    return r.rows[0].user_id as string;
  });
}

export async function consumeMagicLink(token: string, ip?: string | null, ua?: string | null) {
  const userId = await consumeToken(token, "magic_link");
  const u = await withAdmin(async (db) => (await db.query("select totp_enabled from users where id = $1", [userId])).rows[0]);
  return { token: await newSession(userId, "broker", !u.totp_enabled, ip, ua), mfaRequired: !!u.totp_enabled };
}

export async function resetPassword(token: string, password: string) {
  validatePassword(password);
  const userId = await consumeToken(token, "password_reset");
  await withAdmin(async (db) => {
    await db.query("update users set password_hash = $2 where id = $1", [userId, hashPassword(password)]);
    await db.query("update sessions set revoked_at = now() where user_id = $1 and revoked_at is null", [userId]);
  });
}

export async function changePassword(userId: string, current: string, next: string, keepSessionId: string) {
  validatePassword(next);
  await withAdmin(async (db) => {
    const u = (await db.query("select password_hash from users where id = $1", [userId])).rows[0];
    if (!verifyPassword(current, u?.password_hash)) throw badRequest("Current password is incorrect");
    await db.query("update users set password_hash = $2 where id = $1", [userId, hashPassword(next)]);
    await db.query("update sessions set revoked_at = now() where user_id = $1 and id <> $2 and revoked_at is null", [userId, keepSessionId]);
  });
}

// --- Two-step sign-in (broker) -------------------------------------------------
const pendingTotp = new Map<string, { secret: string; until: number }>();

export function beginTotpSetup(user: { id: string; email: string }) {
  const secret = newTotpSecret();
  pendingTotp.set(user.id, { secret, until: Date.now() + 10 * 60_000 });
  const label = encodeURIComponent(`Doorstep:${user.email}`);
  return { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=Doorstep&digits=6&period=30` };
}
export async function confirmTotpSetup(userId: string, code: string) {
  const p = pendingTotp.get(userId);
  if (!p || p.until < Date.now()) throw badRequest("Setup expired. Start again.");
  if (!verifyTotp(p.secret, code)) throw badRequest("That code is not right. Check your phone's clock and try again.");
  pendingTotp.delete(userId);
  await withAdmin((db) => db.query("update users set totp_secret = $2, totp_enabled = true where id = $1", [userId, encryptString(p.secret)]));
}
export async function disableTotp(userId: string, code: string) {
  if (env.requireBrokerMfa) throw badRequest("Two-step sign-in is required for the broker on this server");
  await withAdmin(async (db) => {
    const u = (await db.query("select totp_secret from users where id = $1", [userId])).rows[0];
    if (!u?.totp_secret || !verifyTotp(decryptString(u.totp_secret), code)) throw badRequest("That code is not right");
    await db.query("update users set totp_secret = null, totp_enabled = false where id = $1", [userId]);
  });
}

// --- Door links (clients and helpers) -------------------------------------------
// The code is short, so it is stored as a keyed hash (HMAC with APP_SECRET):
// a copy of the database alone is not enough to work it out.
const codeHash = (linkId: string, code: string) =>
  crypto.createHmac("sha256", env.appSecret).update(`${linkId}:${code}`).digest("hex");

/** Creates (or replaces) a person's door link. Returns the raw token for the email. */
export async function issueDoorLink(dealPersonId: string) {
  const token = randomToken(24);
  await withAdmin(async (db) => {
    await db.query("update door_links set revoked_at = now() where deal_person_id = $1 and revoked_at is null", [dealPersonId]);
    await db.query("insert into door_links(deal_person_id, token_hash, token_enc) values ($1, $2, $3)", [dealPersonId, sha256(token), encryptString(token)]);
  });
  return token;
}

/** The person's current link token (for "Copy link"), or null if none is active. Callers must check permission first. */
export async function currentDoorToken(dealPersonId: string) {
  const row = await withAdmin(async (db) => (await db.query(
    "select token_enc from door_links where deal_person_id = $1 and revoked_at is null order by created_at desc limit 1", [dealPersonId])).rows[0]);
  return row?.token_enc ? decryptString(row.token_enc) : null;
}

async function activeLink(token: string) {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) return null;
  return withAdmin(async (db) => (await db.query(
    `select l.id as link_id, dp.id as deal_person_id, dp.deal_id, dp.role, u.id as user_id, u.email, u.name,
            d.address, b.name as broker_name, b.firm as broker_firm
     from door_links l
     join deal_people dp on dp.id = l.deal_person_id and dp.removed_at is null
     join users u on u.id = dp.user_id and u.disabled_at is null
     join deals d on d.id = dp.deal_id and d.status <> 'archived'
     join users b on b.id = d.broker_id
     where l.token_hash = $1 and l.revoked_at is null`, [sha256(token)])).rows[0] ?? null);
}

function maskEmail(e: string) {
  const [u, d] = e.split("@");
  return `${u.slice(0, 1)}${"•".repeat(Math.max(2, Math.min(6, u.length - 1)))}@${d}`;
}
const GONE = "This link is no longer active. Ask your broker for a new one.";

export async function doorInfo(token: string) {
  const l = await activeLink(token);
  if (!l) throw new HttpError(404, GONE);
  return { firstName: l.name.split(" ")[0], address: l.address, brokerName: l.broker_name, brokerFirm: l.broker_firm,
    maskedEmail: maskEmail(l.email), dealId: l.deal_id as string, userId: l.user_id as string };
}

export async function sendDoorCode(token: string) {
  const l = await activeLink(token);
  if (!l) throw new HttpError(404, GONE);
  checkRate(`doorcode|${l.link_id}`, 5); // at most 5 codes per 15 minutes per link
  countRate(`doorcode|${l.link_id}`);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  await withAdmin(async (db) => {
    await db.query("update door_codes set used_at = now() where door_link_id = $1 and used_at is null", [l.link_id]);
    await db.query("insert into door_codes(door_link_id, code_hash, expires_at) values ($1, $2, now() + interval '10 minutes')",
      [l.link_id, codeHash(l.link_id, code)]);
  });
  await sendEmail({ to: l.email, subject: `Your Doorstep code: ${code}`,
    text: `Your code to open your deal room for ${l.address} is:\n\n${code}\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this email.` });
  return { maskedEmail: maskEmail(l.email) };
}

export async function verifyDoorCode(token: string, code: string, ip?: string | null, ua?: string | null) {
  const l = await activeLink(token);
  if (!l) throw new HttpError(404, GONE);
  const clean = String(code ?? "").replace(/\D/g, "");
  const ok = await withAdmin(async (db) => {
    const c = (await db.query(
      `select id, code_hash, attempts from door_codes
       where door_link_id = $1 and used_at is null and expires_at > now() order by created_at desc limit 1 for update`, [l.link_id])).rows[0];
    if (!c) throw new HttpError(400, "That code has expired. Send yourself a new one.");
    if (c.attempts >= 5) throw new HttpError(429, "Too many tries. Send yourself a new code.");
    const good = clean.length === 6 && crypto.timingSafeEqual(Buffer.from(c.code_hash), Buffer.from(codeHash(l.link_id, clean)));
    await db.query(good ? "update door_codes set used_at = now() where id = $1" : "update door_codes set attempts = attempts + 1 where id = $1", [c.id]);
    if (good) await db.query("update door_links set last_used_at = now() where id = $1", [l.link_id]);
    return good;
  });
  if (!ok) throw new HttpError(400, "That code isn't right. Check the newest email and try again.");
  return { token: await newSession(l.user_id, "door", true, ip, ua), dealId: l.deal_id as string };
}

/** Cancels a person's door link (a new one can be sent later). */
export async function revokeDoorLinks(dealPersonId: string) {
  await withAdmin((db) => db.query("update door_links set revoked_at = now() where deal_person_id = $1 and revoked_at is null", [dealPersonId]));
}
