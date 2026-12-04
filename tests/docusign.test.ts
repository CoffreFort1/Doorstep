// DocuSign signing, end to end against a fake DocuSign server.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetDb, scenario, expectStatus, dealPersonId } from "./helpers";
import { startFakeDocuSign } from "./fake-docusign";
import { closePools, adminPool, withUser } from "../lib/db";
import * as signing from "../lib/services/signing";
import * as door from "../lib/services/door";
import * as deals from "../lib/services/deals";
import * as docs from "../lib/services/documents";
import { drainJobs } from "../worker/processor";

let s: Awaited<ReturnType<typeof scenario>>;
let fake: Awaited<ReturnType<typeof startFakeDocuSign>>;
let requestId = "", envelopeId = "";

beforeAll(async () => {
  process.env.DOCUSIGN_INTEGRATION_KEY = "test-integration-key";
  process.env.DOCUSIGN_SECRET_KEY = "test-secret";
  fake = await startFakeDocuSign({ key: "test-integration-key", secret: "test-secret" });
  process.env.DOCUSIGN_AUTH_BASE = fake.base;
  await resetDb();
  s = await scenario();
});
afterAll(async () => { await fake.close(); await closePools(); });

describe("Connecting a brokerage's DocuSign account", () => {
  it("only an owner or admin can start, and the sign-in link asks for the right scopes", async () => {
    await expectStatus(signing.connectStart(s.marco), 403);
    const { url } = await signing.connectStart(s.broker);
    const u = new URL(url);
    expect(u.searchParams.get("client_id")).toBe("test-integration-key");
    expect(u.searchParams.get("scope")).toBe("signature extended");
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("redirect_uri")).toMatch(/\/api\/docusign\/callback$/);
  });

  it("the callback must carry this person's own state", async () => {
    const { url } = await signing.connectStart(s.broker);
    const state = new URL(url).searchParams.get("state")!;
    await expectStatus(signing.connectCallback(s.marco, "good-code", state), 403);
    await expectStatus(signing.connectCallback(s.broker, "good-code", "forged.state"), 403);
  });

  it("connecting stores the account with encrypted tokens", async () => {
    const { url } = await signing.connectStart(s.broker);
    await signing.connectCallback(s.broker, "good-code", new URL(url).searchParams.get("state")!);
    const st = await signing.connectionStatus(s.marco); // agents can see the status
    expect(st).toMatchObject({ connected: true, accountName: "Ruiz Land DocuSign", canManage: false });
    const row = (await adminPool().query("select access_token_enc, refresh_token_enc from docusign_connections")).rows[0];
    expect(row.access_token_enc).not.toContain("access-");
    expect(row.refresh_token_enc).not.toContain("refresh-");
    await withUser(s.broker.userId, async (db) => {
      await expect(db.query("select * from docusign_connections")).rejects.toThrow(/permission denied/);
    });
  });

  it("another brokerage is not connected", async () => {
    expect((await signing.connectionStatus(s.olivia)).connected).toBe(false);
  });
});

describe("Sending a document for signature", () => {
  it("clients, other agents and other brokerages can't send", async () => {
    const walter = await dealPersonId(s.d1, "walter@client.test");
    await expectStatus(signing.createRequest(s.walter, s.docs.listing, { signerIds: [walter] }), 403);
    await expectStatus(signing.createRequest(s.marco, s.docs.listing, { signerIds: [walter] }), 404);
    await expectStatus(signing.createRequest(s.olivia, s.docs.listing, { signerIds: [walter] }), 404);
  });

  it("private documents and people from other deals are refused", async () => {
    const walter = await dealPersonId(s.d1, "walter@client.test");
    await expectStatus(signing.createRequest(s.broker, s.docs.priv, { signerIds: [walter] }), 400);
    const teresa = await dealPersonId(s.d2, "teresa@client.test");
    await expectStatus(signing.createRequest(s.broker, s.docs.listing, { signerIds: [teresa] }), 400);
  });

  it("creates a draft envelope with embedded signers and opens DocuSign's field screen", async () => {
    const walter = await dealPersonId(s.d1, "walter@client.test");
    const karen = await dealPersonId(s.d1, "karen@client.test");
    const item = (await deals.getDealForBroker(s.broker, s.d1)).items.find((i: { label: string }) => i.label === "Review and sign the listing agreement")!;
    const r = await signing.createRequest(s.broker, s.docs.listing, { signerIds: [karen, walter], itemId: item.id });
    requestId = r.requestId;
    expect(r.url).toMatch(/\/fake-sender\//);
    const e = [...fake.envelopes.values()].at(-1)!;
    envelopeId = e.id;
    expect(e.status).toBe("created"); // a draft until the agent presses Send
    expect(e.documents[0]).toMatchObject({ name: "Listing agreement", fileExtension: "pdf" });
    expect(Buffer.from(e.documents[0].documentBase64, "base64").subarray(0, 4).toString()).toBe("%PDF");
    expect(e.signers.map((x) => [x.name, x.routingOrder, x.clientUserId])).toEqual([
      ["Walter Hensley", "1", walter], ["Karen Hensley-Moore", "2", karen]]); // client signs first, all embedded
  });

  it("before the agent presses Send, signers can't open the signing screen", async () => {
    await expectStatus(signing.signingUrl(s.walter, requestId), 400);
  });
});

describe("Signing inside Doorstep", () => {
  it("after Send, the client sees the request and can open their signing screen", async () => {
    fake.send(envelopeId);
    expect(await signing.refreshRequest(requestId)).toBe("sent");
    const page = await door.getDoor(s.walter, s.d1);
    expect(page.signatures).toEqual([expect.objectContaining({ id: requestId, document_name: "Listing agreement", my_status: "pending", waiting_on_others: 0 })]);
    const { url } = await signing.signingUrl(s.walter, requestId);
    expect(url).toMatch(/\/fake-signing\/env-\d+\/1\?return=/);
  });

  it("only listed signers can sign, and only their own place", async () => {
    await expectStatus(signing.signingUrl(s.alan, requestId), 403); // helper on the deal but not a signer
    await expectStatus(signing.signingUrl(s.teresa, requestId), 404); // client of another deal
    const karenView = await door.getDoor(s.karen, s.d1);
    expect(karenView.signatures[0].waiting_on_others).toBe(1); // waits for Walter
  });

  it("when everyone has signed, the signed PDF is filed under Signed and the step ticks itself", async () => {
    fake.sign(envelopeId, "1");
    expect(await signing.refreshRequest(requestId)).toBe("delivered");
    await expectStatus(signing.signingUrl(s.walter, requestId), 400); // already signed
    fake.sign(envelopeId, "2");
    expect(await signing.refreshRequest(requestId)).toBe("completed");
    await drainJobs(); // virus check + reading
    const page = await door.getDoor(s.walter, s.d1);
    const signed = page.documents.find((d) => d.name === "Listing agreement (signed)");
    expect(signed?.section).toBe("signed");
    expect(page.items.find((i) => i.label === "Review and sign the listing agreement")?.done).toBe(true);
    const link = await docs.openLink(s.walter, signed!.id, false);
    const file = await docs.serveLink(s.walter, link.url.split("/").pop()!);
    expect(file.bytes.toString("latin1")).toContain("SIGNED COPY of Listing agreement");
    const activity = (await deals.getDealForBroker(s.broker, s.d1)).activity.map((a: { action: string }) => a.action);
    expect(activity).toEqual(expect.arrayContaining(["sign.draft", "sign.sent", "sign.view", "sign.completed"]));
  });

  it("filing happens once, even if DocuSign reports completion again", async () => {
    await signing.refreshRequest(requestId);
    const n = (await adminPool().query("select count(*)::int as n from documents where name = 'Listing agreement (signed)'")).rows[0].n;
    expect(n).toBe(1);
  });
});

describe("Webhook, token refresh and cancelling", () => {
  it("the webhook needs the request's secret token and only schedules a status check", async () => {
    await expectStatus(signing.webhook(requestId, "wrong-token"), 404);
    const token = "x".repeat(43);
    await adminPool().query("update signature_requests set webhook_token_hash = encode(sha256($2::bytea), 'hex') where id = $1", [requestId, token]);
    await signing.webhook(requestId, token);
    const jobs = (await adminPool().query("select payload from jobs where kind = 'signature_refresh'")).rows;
    expect(jobs.at(-1)!.payload).toEqual({ requestId });
  });

  it("an expired access token is refreshed automatically", async () => {
    const walter = await dealPersonId(s.d1, "walter@client.test");
    fake.expireAccessToken();
    const r = await signing.createRequest(s.broker, s.docs.listing, { signerIds: [walter] });
    expect(fake.calls.filter((c) => c.path === "/oauth/token" && c.body.grant_type === "refresh_token").length).toBeGreaterThan(0);
    await signing.cancelRequest(s.broker, r.requestId);
    const last = [...fake.envelopes.values()].at(-1)!;
    expect(last.status).toBe("voided");
    const row = (await adminPool().query("select status from signature_requests where id = $1", [r.requestId])).rows[0];
    expect(row.status).toBe("voided");
  });

  it("a declined envelope is recorded and nothing is filed", async () => {
    const walter = await dealPersonId(s.d1, "walter@client.test");
    const r = await signing.createRequest(s.broker, s.docs.listing, { signerIds: [walter] });
    const e = [...fake.envelopes.values()].at(-1)!;
    fake.send(e.id); fake.decline(e.id, "1");
    expect(await signing.refreshRequest(r.requestId)).toBe("declined");
    const row = (await adminPool().query("select signed_document_id from signature_requests where id = $1", [r.requestId])).rows[0];
    expect(row.signed_document_id).toBeNull();
  });
});
