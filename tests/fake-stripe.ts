// A local fake Stripe API server for tests, built on the playground's simulated Stripe.
import http from "node:http";
import crypto from "node:crypto";
import { fakeStripeApi } from "../lib/dev/fake-stripe";

export async function startFakeStripe() {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      const path = url.pathname.replace(/^\/v1\//, "").split("/").filter(Boolean);
      const form = new URLSearchParams(req.method === "GET" ? url.search : body);
      const r = fakeStripeApi(req.method ?? "GET", path, req.headers.authorization ?? null, form);
      res.writeHead(r.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** A webhook body and Stripe-Signature header, as Stripe would send them. */
export function signedEvent(secret: string, event: object, t = Math.floor(Date.now() / 1000)) {
  const payload = JSON.stringify(event);
  const sig = crypto.createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  return { payload, header: `t=${t},v1=${sig}` };
}
