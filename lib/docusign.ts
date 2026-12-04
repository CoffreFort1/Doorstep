// DocuSign eSignature REST API v2.1 client (Authorization Code Grant).
// Doorstep is one DocuSign "app" (integration key); each brokerage connects its
// own DocuSign account once. Tokens are stored encrypted per brokerage.
//
// Endpoints follow DocuSign's developer documentation:
//   authorize  {auth}/oauth/auth?response_type=code&scope=signature%20extended&client_id=&redirect_uri=&state=
//   token      POST {auth}/oauth/token   (Basic base64(integrationKey:secret); grant_type=authorization_code|refresh_token)
//   userinfo   GET  {auth}/oauth/userinfo -> accounts[] { account_id, account_name, is_default, base_uri }
//   API base   {base_uri}/restapi/v2.1/accounts/{account_id}
import { withAdmin } from "./db";
import { env } from "./env";
import { encryptString, decryptString } from "./crypto";
import { HttpError } from "./errors";

export const docusignConfigured = () => !!(env.docusignIntegrationKey && env.docusignSecret);

function authBase() {
  if (env.docusignAuthBase) return env.docusignAuthBase.replace(/\/$/, "");
  return env.docusignEnv === "production" ? "https://account.docusign.com" : "https://account-d.docusign.com";
}
export const redirectUri = () => `${env.appUrl}/api/docusign/callback`;

export function authorizeUrl(state: string) {
  const q = new URLSearchParams({
    response_type: "code", scope: "signature extended", client_id: env.docusignIntegrationKey,
    redirect_uri: redirectUri(), state,
  });
  return `${authBase()}/oauth/auth?${q}`;
}

interface Tokens { access_token: string; refresh_token: string; expires_in: number }

async function tokenRequest(body: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${authBase()}/oauth/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${env.docusignIntegrationKey}:${env.docusignSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(body).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new HttpError(502, `DocuSign sign-in failed: ${data.error_description || data.error || res.status}`);
  return data;
}

export async function exchangeCode(code: string) { return tokenRequest({ grant_type: "authorization_code", code }); }

export async function userInfo(accessToken: string) {
  const res = await fetch(`${authBase()}/oauth/userinfo`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new HttpError(502, `DocuSign account lookup failed (${res.status})`);
  return res.json() as Promise<{ email: string; name: string; accounts: { account_id: string; account_name: string; is_default: boolean; base_uri: string }[] }>;
}

export async function saveConnection(firmId: string, userId: string, email: string, t: Tokens, acct: { account_id: string; account_name: string; base_uri: string }) {
  await withAdmin((db) => db.query(
    `insert into docusign_connections(firm_id, account_id, account_name, base_uri, access_token_enc, refresh_token_enc, expires_at, connected_by, connected_by_email, connected_at, last_error)
     values ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7), $8, $9, now(), null)
     on conflict (firm_id) do update set account_id = excluded.account_id, account_name = excluded.account_name, base_uri = excluded.base_uri,
       access_token_enc = excluded.access_token_enc, refresh_token_enc = excluded.refresh_token_enc, expires_at = excluded.expires_at,
       connected_by = excluded.connected_by, connected_by_email = excluded.connected_by_email, connected_at = now(), last_error = null`,
    [firmId, acct.account_id, acct.account_name, acct.base_uri.replace(/\/$/, ""), encryptString(t.access_token), encryptString(t.refresh_token),
      Math.max(60, Number(t.expires_in) || 3600), userId, email]));
}

interface Conn { firm_id: string; account_id: string; base_uri: string; access: string; refresh: string; expires_at: Date }

async function loadConnection(firmId: string): Promise<Conn> {
  const r = await withAdmin(async (db) => (await db.query("select * from docusign_connections where firm_id = $1", [firmId])).rows[0]);
  if (!r) throw new HttpError(409, "Your brokerage hasn't connected DocuSign yet. An owner or admin can connect it under Team and settings.", "docusign_not_connected");
  return { firm_id: r.firm_id, account_id: r.account_id, base_uri: r.base_uri, access: decryptString(r.access_token_enc), refresh: decryptString(r.refresh_token_enc), expires_at: new Date(r.expires_at) };
}

/** Exchanges the refresh token for new tokens (with the "extended" scope the refresh token is renewed too). */
export async function refreshConnection(firmId: string): Promise<Conn> {
  const c = await loadConnection(firmId);
  try {
    const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: c.refresh });
    await withAdmin((db) => db.query(
      `update docusign_connections set access_token_enc = $2, refresh_token_enc = $3, expires_at = now() + make_interval(secs => $4), last_error = null where firm_id = $1`,
      [firmId, encryptString(t.access_token), encryptString(t.refresh_token || c.refresh), Math.max(60, Number(t.expires_in) || 3600)]));
    return { ...c, access: t.access_token, refresh: t.refresh_token || c.refresh, expires_at: new Date(Date.now() + (Number(t.expires_in) || 3600) * 1000) };
  } catch (e) {
    await withAdmin((db) => db.query("update docusign_connections set last_error = $2 where firm_id = $1", [firmId, String((e as Error).message).slice(0, 300)]));
    throw new HttpError(409, "The DocuSign connection has expired. An owner or admin needs to reconnect DocuSign under Team and settings.", "docusign_reconnect");
  }
}

/** Calls the eSignature API for a brokerage, refreshing the token when needed. */
async function call(firmId: string, method: string, path: string, body?: unknown, raw = false): Promise<any> {
  let c = await loadConnection(firmId);
  if (c.expires_at.getTime() - Date.now() < 5 * 60_000) c = await refreshConnection(firmId);
  const go = (conn: Conn) => fetch(`${conn.base_uri}/restapi/v2.1/accounts/${conn.account_id}${path}`, {
    method,
    headers: { Authorization: `Bearer ${conn.access}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), Accept: raw ? "application/pdf" : "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let res = await go(c);
  if (res.status === 401) res = await go(await refreshConnection(firmId));
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new HttpError(502, `DocuSign said: ${err.message || err.errorCode || res.status}`);
  }
  return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
}

export interface Signer { email: string; name: string; recipientId: string; routingOrder: number; clientUserId: string }

/** Creates a draft envelope (status "created") so the agent can place the signature fields before sending. */
export async function createDraft(firmId: string, input: {
  subject: string; documentName: string; fileExtension: string; bytes: Buffer; signers: Signer[]; webhookUrl: string | null;
}) {
  const definition: Record<string, unknown> = {
    status: "created",
    emailSubject: input.subject.slice(0, 100),
    documents: [{ documentId: "1", name: input.documentName, fileExtension: input.fileExtension, documentBase64: input.bytes.toString("base64") }],
    // clientUserId makes each signer "embedded": they sign inside Doorstep, not from a DocuSign email.
    recipients: { signers: input.signers.map((s) => ({ ...s, routingOrder: String(s.routingOrder) })) },
  };
  if (input.webhookUrl) {
    definition.eventNotification = {
      url: input.webhookUrl, requireAcknowledgment: "true", loggingEnabled: "true",
      eventData: { version: "restv2.1" },
      events: ["envelope-sent", "envelope-delivered", "envelope-completed", "envelope-declined", "envelope-voided", "recipient-completed", "recipient-declined"],
    };
  }
  return call(firmId, "POST", "/envelopes", definition) as Promise<{ envelopeId: string; status: string }>;
}

/** DocuSign's own screen where the agent places signature fields and presses Send. The URL lasts 10 minutes. */
export async function senderViewUrl(firmId: string, envelopeId: string, returnUrl: string) {
  const r = await call(firmId, "POST", `/envelopes/${envelopeId}/views/sender`, {
    returnUrl,
    settings: { startingScreen: "Tagger", showBackButton: "false", sendButtonAction: "send", recipientSettings: { showEditRecipients: "false" } },
  });
  return r.url as string;
}

/** The signing screen for one embedded signer. The URL lasts 5 minutes; DocuSign appends ?event=signing_complete etc. to returnUrl. */
export async function recipientViewUrl(firmId: string, envelopeId: string, s: { email: string; userName: string; clientUserId: string; recipientId: string; returnUrl: string }) {
  const r = await call(firmId, "POST", `/envelopes/${envelopeId}/views/recipient`, {
    returnUrl: s.returnUrl, authenticationMethod: "email", email: s.email, userName: s.userName, clientUserId: s.clientUserId, recipientId: s.recipientId,
  });
  return r.url as string;
}

export async function getEnvelope(firmId: string, envelopeId: string) {
  return call(firmId, "GET", `/envelopes/${envelopeId}`) as Promise<{ status: string; sentDateTime?: string; completedDateTime?: string }>;
}
export async function getRecipients(firmId: string, envelopeId: string) {
  return call(firmId, "GET", `/envelopes/${envelopeId}/recipients`) as Promise<{ signers: { recipientId: string; clientUserId?: string; status: string; signedDateTime?: string }[] }>;
}
/** All documents as one PDF, with DocuSign's certificate of completion at the end. */
export async function downloadSigned(firmId: string, envelopeId: string): Promise<Buffer> {
  return call(firmId, "GET", `/envelopes/${envelopeId}/documents/combined?certificate=true`, undefined, true);
}
export async function voidEnvelope(firmId: string, envelopeId: string, reason: string) {
  return call(firmId, "PUT", `/envelopes/${envelopeId}`, { status: "voided", voidedReason: reason.slice(0, 200) });
}
