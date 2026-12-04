import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { HttpError, unauthorized } from "./errors";
import { getSessionUser, SESSION_COOKIE, type SessionUser } from "./auth";
import { env } from "./env";

export function clientIp(req: NextRequest) {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || null;
}

export async function currentUser(opts: { allowPendingMfa?: boolean } = {}): Promise<SessionUser> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const user = await getSessionUser(token);
  if (!user) throw unauthorized();
  if (!user.mfaPassed && !opts.allowPendingMfa) throw unauthorized("mfa_required");
  return user;
}

export function sessionCookie(res: NextResponse, token: string | null, kind: "broker" | "door" = "broker") {
  res.cookies.set(SESSION_COOKIE, token ?? "", {
    httpOnly: true, secure: env.isProd, sameSite: "lax", path: "/",
    maxAge: token ? (kind === "door" ? env.doorSessionDays * 86400 : env.sessionMaxHours * 3600) : 0,
  });
  return res;
}

/** Staff console cookie: separate from brokers', never sent on cross-site requests. */
export function staffCookie(res: NextResponse, token: string | null) {
  res.cookies.set("ds_staff", token ?? "", { httpOnly: true, secure: env.isProd, sameSite: "strict", path: "/", maxAge: token ? 8 * 3600 : 0 });
  return res;
}

/** Blocks cross-site form posts: state-changing requests must come from our own origin. */
export function checkOrigin(req: NextRequest) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (!origin) return; // non-browser clients; cookies are SameSite=Lax regardless
  try {
    const o = new URL(origin).host;
    // Test playground only: GitHub Codespaces port forwarding rewrites Origin to
    // localhost, which would otherwise block every sign-in. Never applies on a real server.
    if (env.playground && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) return;
    // Behind a proxy (Fly, Codespaces) the Host header may be internal; APP_URL is the public address.
    if (o !== host && o !== new URL(env.appUrl).host) throw new HttpError(403, "Cross-site request blocked");
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(403, "Cross-site request blocked");
  }
}

export function errorResponse(e: unknown) {
  if (e instanceof HttpError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  const pg = e as { code?: string; message?: string };
  // Postgres refused the row (RLS / permission): never leak details.
  if (pg?.code === "42501" || /row-level security|permission denied/i.test(pg?.message ?? "")) {
    return NextResponse.json({ error: "You do not have access to this" }, { status: 403 });
  }
  if (pg?.code === "22P02") return NextResponse.json({ error: "Not found" }, { status: 404 });
  console.error("[api]", e);
  return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
}
