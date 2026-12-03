import pg from "pg";
import { migrate } from "../scripts/migrate";
import { closePools, adminPool } from "../lib/db";
import { createBroker } from "../lib/auth";
import * as deals from "../lib/services/deals";
import * as people from "../lib/services/people";
import * as docs from "../lib/services/documents";
import { drainJobs } from "../worker/processor";
import { outbox } from "../lib/adapters/email";
import { makePdf } from "./fixtures";

export async function resetDb() {
  await closePools();
  const url = new URL(process.env.DATABASE_URL_ADMIN!);
  const server = new URL(url); server.pathname = "/postgres";
  const c = new pg.Client({ connectionString: server.toString() });
  await c.connect();
  await c.query("drop database if exists doorstep_test with (force)");
  await c.end();
  await migrate({ adminUrl: url.toString(), appPassword: new URL(process.env.DATABASE_URL!).password || "change-me" });
}

export const ctx = (userId: string) => ({ userId, ip: "127.0.0.1" });
export async function userIdByEmail(email: string) {
  return (await adminPool().query("select id from users where email = $1", [email])).rows[0].id as string;
}
export async function dealPersonId(dealId: string, email: string) {
  return (await adminPool().query(
    "select dp.id from deal_people dp join users u on u.id = dp.user_id where dp.deal_id = $1 and u.email = $2 and dp.removed_at is null",
    [dealId, email])).rows[0].id as string;
}
/** The door link token from the most recent email to this address. */
export function lastDoorToken(email: string) {
  const m = [...outbox].reverse().find((x) => x.to === email && /\/door\//.test(x.text));
  return m!.text.match(/\/door\/([\w-]+)/)![1];
}
export function lastCode(email: string) {
  const m = [...outbox].reverse().find((x) => x.to === email && /code/i.test(x.subject));
  return m!.subject.match(/(\d{6})/)![1];
}

export const SECRET_TEXT = "Zebra note: our commission split with the co-broker is 70/30 and the seller's floor is $590,000.";

/**
 * One broker (Dana) with two deals:
 *  418 Prairie Ave: client Walter, helper Karen (can act), attorney Alan (view only)
 *  Harlan Farm:     client Teresa
 */
export async function scenario() {
  const brokerId = await createBroker({ email: "dana@ruiz.test", name: "Dana Ruiz", password: "broker-password-1", firm: "Ruiz Land & Commercial", phone: "(555) 201-4478" });
  const b = ctx(brokerId);
  const d1 = (await deals.createDeal(b, { address: "418 Prairie Ave", city: "Sterling", state: "CO", template: "listing" })).id;
  const d2 = (await deals.createDeal(b, { address: "Harlan Farm, 160 acres", city: "Logan County", state: "CO", template: "x1031" })).id;
  await people.addPerson(b, d1, { email: "walter@client.test", name: "Walter Hensley", role: "client" });
  await people.addPerson(b, d1, { email: "karen@client.test", name: "Karen Hensley-Moore", role: "helper", relation: "Daughter", canAct: true });
  await people.addPerson(b, d1, { email: "alan@law.test", name: "Alan Attorney", role: "helper", relation: "Attorney", canAct: false });
  await people.addPerson(b, d2, { email: "teresa@client.test", name: "Teresa Okafor", role: "client" });

  const listing = await docs.uploadDocument(b, d1, { fileName: "listing.pdf", title: "Listing agreement", section: "review",
    note: "Please read and sign when ready.", data: makePdf(["Listing agreement. Commission of 6 percent of the sale price. List price $640,000."]) });
  const priv = await docs.uploadDocument(b, d1, { fileName: "notes.pdf", title: "Pricing notes (private)", section: "private", data: makePdf([SECRET_TEXT]) });
  const farm = await docs.uploadDocument(b, d2, { fileName: "contract.pdf", title: "Purchase contract", section: "review",
    data: makePdf(["Purchase contract for Harlan Farm. Price $1,120,000. Water rights: 120 shares."]) });
  await drainJobs();

  const id = async (e: string) => ctx(await userIdByEmail(e));
  return {
    d1, d2, broker: b,
    walter: await id("walter@client.test"), karen: await id("karen@client.test"), alan: await id("alan@law.test"), teresa: await id("teresa@client.test"),
    docs: { listing: listing.id, priv: priv.id, farm: farm.id },
  };
}

export async function expectStatus(p: Promise<unknown>, status: number) {
  try { await p; } catch (e) {
    const s = (e as { status?: number }).status;
    if (s === status) return;
    throw new Error(`Expected HTTP ${status}, got ${s ?? "error"}: ${(e as Error).message}`);
  }
  throw new Error(`Expected HTTP ${status}, but the call succeeded`);
}
