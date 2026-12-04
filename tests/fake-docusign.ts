// A small fake of the DocuSign endpoints Doorstep uses, for tests.
// It checks credentials the way DocuSign does (Basic auth on /oauth/token,
// Bearer tokens on API calls) and keeps envelopes in memory.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { makePdf } from "./fixtures";

export interface FakeEnvelope {
  id: string; status: string; emailSubject: string;
  documents: { documentId: string; name: string; fileExtension: string; documentBase64: string }[];
  signers: { email: string; name: string; recipientId: string; routingOrder: string; clientUserId: string; status: string; signedDateTime?: string }[];
  eventNotification?: any;
}

export async function startFakeDocuSign(opts: { key: string; secret: string }) {
  const envelopes = new Map<string, FakeEnvelope>();
  const calls: { method: string; path: string; body?: any }[] = [];
  let access = "", refresh = "", n = 0;
  let expireAccessNow = false;

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url!, "http://x");
    const send = (code: number, body: unknown, type = "application/json") => {
      res.writeHead(code, { "Content-Type": type });
      res.end(type === "application/json" ? JSON.stringify(body) : body as Buffer);
    };
    let body: any;
    try { body = raw && req.headers["content-type"]?.includes("json") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)); } catch { body = {}; }
    calls.push({ method: req.method!, path: url.pathname + url.search, body });

    if (url.pathname === "/oauth/token") {
      const expected = "Basic " + Buffer.from(`${opts.key}:${opts.secret}`).toString("base64");
      if (req.headers.authorization !== expected) return send(401, { error: "invalid_client" });
      if (body.grant_type === "authorization_code" && body.code === "good-code") {}
      else if (body.grant_type === "refresh_token" && body.refresh_token === refresh) {}
      else return send(400, { error: "invalid_grant" });
      n++; access = `access-${n}`; refresh = `refresh-${n}`; expireAccessNow = false;
      return send(200, { access_token: access, refresh_token: refresh, expires_in: 28800, token_type: "Bearer" });
    }
    if (req.headers.authorization !== `Bearer ${access}` || expireAccessNow) return send(401, { errorCode: "USER_AUTHENTICATION_FAILED" });
    if (url.pathname === "/oauth/userinfo") {
      return send(200, { email: "office@ruiz.test", name: "Ruiz Office", accounts: [{ account_id: "acct-123", account_name: "Ruiz Land DocuSign", is_default: true, base_uri: base }] });
    }
    const m = url.pathname.match(/^\/restapi\/v2\.1\/accounts\/acct-123(\/envelopes(?:\/([^/]+))?(?:\/(.*))?)?$/);
    if (!m) return send(404, { errorCode: "NOT_FOUND" });
    const [, , envId, rest] = m;
    if (!envId && req.method === "POST") {
      if (!body.documents?.[0]?.documentBase64 || !body.recipients?.signers?.length) return send(400, { errorCode: "INVALID_REQUEST_BODY" });
      const id = `env-${envelopes.size + 1}`;
      envelopes.set(id, { id, status: body.status || "sent", emailSubject: body.emailSubject, documents: body.documents, eventNotification: body.eventNotification,
        signers: body.recipients.signers.map((s: any) => ({ ...s, status: "created" })) });
      return send(201, { envelopeId: id, status: body.status || "sent" });
    }
    const e = envId ? envelopes.get(envId) : undefined;
    if (!e) return send(404, { errorCode: "ENVELOPE_DOES_NOT_EXIST" });
    if (!rest && req.method === "GET") return send(200, { envelopeId: e.id, status: e.status });
    if (!rest && req.method === "PUT") { if (body.status === "voided") e.status = "voided"; return send(200, {}); }
    if (rest === "views/sender") return send(201, { url: `${base}/fake-sender/${e.id}?return=${encodeURIComponent(body.returnUrl)}` });
    if (rest === "views/recipient") {
      const s = e.signers.find((x) => x.clientUserId === body.clientUserId && x.recipientId === body.recipientId && x.email === body.email);
      if (!s) return send(400, { errorCode: "UNKNOWN_ENVELOPE_RECIPIENT" });
      if (!["sent", "delivered"].includes(e.status)) return send(400, { errorCode: "ENVELOPE_INVALID_STATUS" });
      return send(201, { url: `${base}/fake-signing/${e.id}/${s.recipientId}?return=${encodeURIComponent(body.returnUrl)}` });
    }
    if (rest === "recipients") return send(200, { signers: e.signers.map((s) => ({ recipientId: s.recipientId, clientUserId: s.clientUserId, status: s.status, signedDateTime: s.signedDateTime })) });
    if (rest === "documents/combined") {
      if (e.status !== "completed") return send(400, { errorCode: "ENVELOPE_NOT_COMPLETE" });
      return send(200, makePdf([`SIGNED COPY of ${e.documents[0].name}. Signed by ${e.signers.map((s) => s.name).join(", ")}.`, "Certificate of Completion"]), "application/pdf");
    }
    return send(404, { errorCode: "NOT_FOUND" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    base, envelopes, calls,
    /** The agent pressed Send in DocuSign's screen. */
    send(id: string) { const e = envelopes.get(id)!; e.status = "sent"; e.signers.forEach((s) => (s.status = "sent")); },
    /** A signer finished signing; the envelope completes when everyone has. */
    sign(id: string, recipientId: string) {
      const e = envelopes.get(id)!;
      const s = e.signers.find((x) => x.recipientId === recipientId)!;
      s.status = "completed"; s.signedDateTime = new Date().toISOString();
      e.status = e.signers.every((x) => x.status === "completed") ? "completed" : "delivered";
    },
    decline(id: string, recipientId: string) { const e = envelopes.get(id)!; e.signers.find((x) => x.recipientId === recipientId)!.status = "declined"; e.status = "declined"; },
    expireAccessToken() { expireAccessNow = true; },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
