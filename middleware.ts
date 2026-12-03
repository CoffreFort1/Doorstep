import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";

// Optional access gate for shared test environments (e.g. a public Codespaces port).
// Active only when TEST_ACCESS_PASSWORD is set: every page and API call then needs HTTP
// Basic auth first, so the playground's demo sign-in and mailbox (which shows every
// sign-in link and code) are not open to anyone who learns the URL. Off in production.
export const config = {
  runtime: "nodejs",
  matcher: ["/((?!api/health|_next/static|_next/image|favicon.ico).*)"],
};

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function middleware(req: NextRequest) {
  const password = process.env.TEST_ACCESS_PASSWORD;
  if (!password) return NextResponse.next();
  const user = process.env.TEST_ACCESS_USER || "tester";
  const auth = req.headers.get("authorization") || "";
  if (auth.startsWith("Basic ")) {
    const decoded = Buffer.from(auth.slice(6), "base64").toString();
    const i = decoded.indexOf(":");
    if (i > 0 && same(decoded.slice(0, i), user) && same(decoded.slice(i + 1), password)) {
      return NextResponse.next();
    }
  }
  return new NextResponse("Access to this test environment requires a username and password.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Doorstep test", charset="UTF-8"', "Cache-Control": "no-store" },
  });
}
