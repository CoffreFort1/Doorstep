// TEST PLAYGROUND ONLY: a simulated DocuSign so the signing flow can be tried
// without a DocuSign account. It answers the same API calls Doorstep makes and
// shows simple "place fields / send" and "sign" pages in place of DocuSign's.
// Every entry point checks env.playground; on a real server it does nothing.
import { NextResponse } from "next/server";
import { env } from "../env";
import { esc } from "../html";
import { makePdf } from "../../tests/fixtures";

interface Env { id: string; status: string; name: string; signers: { name: string; email: string; recipientId: string; clientUserId: string; status: string }[] }
const g = globalThis as unknown as { __fakeEnvelopes?: Map<string, Env> };
const envelopes: Map<string, Env> = (g.__fakeEnvelopes ??= new Map<string, Env>());

export const FAKE_TOKEN = "playground-docusign-token";
export const internalBase = () => `${process.env.DEV_INTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`}/api/dev/docusign`;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status });
const page = (title: string, body: string) => new NextResponse(
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
  <style>body{font:18px/1.5 system-ui;margin:0;background:#f4f4f6;color:#16131c}.bar{background:#ffce00;padding:10px 16px;font-weight:700}
  main{max-width:640px;margin:24px auto;padding:0 16px}.doc{background:#fff;border:1px solid #ddd;border-radius:10px;padding:20px;margin:14px 0}
  button{font:inherit;font-weight:700;border:0;border-radius:8px;padding:12px 20px;margin-right:8px;cursor:pointer}.go{background:#4c00ff;color:#fff}.no{background:#e5e5ea}
  .sig{border:2px dashed #4c00ff;border-radius:8px;padding:10px;color:#4c00ff;display:inline-block;margin-top:10px}</style></head>
  <body><div class="bar">Simulated DocuSign (test playground). Real DocuSign looks different.</div><main>${body}</main></body></html>`,
  { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });

function safeReturn(u: string | null) {
  try { const x = new URL(u ?? ""); return x.origin === new URL(env.appUrl).origin ? x : null; } catch { return null; }
}

/** API calls from Doorstep's server (Bearer token). */
export async function fakeApi(method: string, path: string[], auth: string | null, body: any, search: URLSearchParams) {
  if (!env.playground) return json({ errorCode: "NOT_FOUND" }, 404);
  if (auth !== `Bearer ${FAKE_TOKEN}`) return json({ errorCode: "USER_AUTHENTICATION_FAILED" }, 401);
  const [, , , , , envId, ...rest] = path; // restapi v2.1 accounts {acct} envelopes {id} ...
  if (!envId && method === "POST") {
    const id = `sim-${Date.now().toString(36)}-${envelopes.size + 1}`;
    envelopes.set(id, { id, status: body.status || "sent", name: body.documents?.[0]?.name ?? "Document",
      signers: (body.recipients?.signers ?? []).map((s: any) => ({ name: s.name, email: s.email, recipientId: s.recipientId, clientUserId: s.clientUserId, status: "created" })) });
    return json({ envelopeId: id, status: body.status || "sent" }, 201);
  }
  const e = envelopes.get(envId);
  if (!e) return json({ errorCode: "ENVELOPE_DOES_NOT_EXIST" }, 404);
  const sub = rest.join("/");
  if (!sub && method === "GET") return json({ envelopeId: e.id, status: e.status });
  if (!sub && method === "PUT") { if (body.status === "voided") e.status = "voided"; return json({}); }
  if (sub === "views/sender") return json({ url: `${env.appUrl}/api/dev/docusign/view/sender/${e.id}?return=${encodeURIComponent(body.returnUrl)}` }, 201);
  if (sub === "views/recipient") {
    const s = e.signers.find((x) => x.clientUserId === body.clientUserId && x.recipientId === body.recipientId);
    if (!s || !["sent", "delivered"].includes(e.status)) return json({ errorCode: "UNKNOWN_ENVELOPE_RECIPIENT" }, 400);
    return json({ url: `${env.appUrl}/api/dev/docusign/view/sign/${e.id}/${s.recipientId}?return=${encodeURIComponent(body.returnUrl)}` }, 201);
  }
  if (sub === "recipients") return json({ signers: e.signers.map((s) => ({ recipientId: s.recipientId, clientUserId: s.clientUserId, status: s.status })) });
  if (sub === "documents/combined" && search) {
    if (e.status !== "completed") return json({ errorCode: "ENVELOPE_NOT_COMPLETE" }, 400);
    const pdf = makePdf([`${e.name}\n\nSIGNED (simulated DocuSign) by:\n${e.signers.map((s) => `- ${s.name}, ${new Date().toDateString()}`).join("\n")}`, "Certificate of Completion (simulated)"]);
    return new NextResponse(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf" } });
  }
  return json({ errorCode: "NOT_FOUND" }, 404);
}

/** The pages a person's browser visits in place of DocuSign's screens. */
export async function fakeView(method: string, path: string[], search: URLSearchParams, form: URLSearchParams | null) {
  if (!env.playground) return new NextResponse("Not found", { status: 404 });
  const [kind, envId, recipientId] = path;
  const e = envelopes.get(envId);
  const ret = safeReturn(search.get("return"));
  if (!e || !ret) return page("Not found", "<p>This simulated DocuSign link has expired. Go back to Doorstep and try again.</p>");
  if (kind === "sender") {
    if (method === "POST") {
      const action = form?.get("action");
      if (action === "send") { e.status = "sent"; e.signers.forEach((s) => (s.status = "sent")); }
      ret.searchParams.set("event", action === "send" ? "send" : "save");
      return NextResponse.redirect(ret, 303);
    }
    return page("Place fields", `<h1>Place signature fields</h1><p>In real DocuSign you’d drag <b>Signature</b> and <b>Date</b> boxes onto the document here.</p>
      <div class="doc"><b>${esc(e.name)}</b><br><span class="sig">Signature: ${esc(e.signers.map((s) => s.name).join(", "))}</span></div>
      <form method="post"><button class="go" name="action" value="send">Send</button><button class="no" name="action" value="save">Save draft</button></form>`);
  }
  if (kind === "sign") {
    const s = e.signers.find((x) => x.recipientId === recipientId);
    if (!s) return page("Not found", "<p>Unknown signer.</p>");
    if (method === "POST") {
      const action = form?.get("action");
      if (action === "sign") {
        s.status = "completed";
        e.status = e.signers.every((x) => x.status === "completed") ? "completed" : "delivered";
      } else if (action === "decline") { s.status = "declined"; e.status = "declined"; }
      ret.searchParams.set("event", action === "sign" ? "signing_complete" : action === "decline" ? "decline" : "cancel");
      return NextResponse.redirect(ret, 303);
    }
    return page("Sign", `<h1>Please sign</h1><p>Hello ${esc(s.name)}. Review the document and sign below.</p>
      <div class="doc"><b>${esc(e.name)}</b><p>(The document would appear here.)</p><span class="sig">Sign here</span></div>
      <form method="post"><button class="go" name="action" value="sign">Sign</button><button class="no" name="action" value="later">Finish later</button><button class="no" name="action" value="decline">Decline</button></form>`);
  }
  return page("Not found", "<p>Not found.</p>");
}
