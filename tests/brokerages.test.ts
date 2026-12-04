// Many brokerages in one system: who sees and manages what.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetDb, scenario, expectStatus, addAgent } from "./helpers";
import { closePools, withUser, adminPool } from "../lib/db";
import * as auth from "../lib/auth";
import * as deals from "../lib/services/deals";
import * as docs from "../lib/services/documents";
import * as team from "../lib/services/team";
import * as door from "../lib/services/door";

let s: Awaited<ReturnType<typeof scenario>>;
beforeAll(async () => { await resetDb(); s = await scenario(); });
afterAll(async () => { await closePools(); });

describe("Agents and owners inside one brokerage", () => {
  it("an agent sees only their own deals", async () => {
    expect((await deals.listDeals(s.marco)).map((d) => d.address)).toEqual(["12 Elm St"]);
    await expectStatus(deals.getDealForBroker(s.marco, s.d1), 404);
    await expectStatus(docs.openLink(s.marco, (await adminPool().query("select id from documents where deal_id = $1 limit 1", [s.d1])).rows[0].id, true), 404);
  });

  it("the owner sees every deal in the brokerage, and can narrow to their own", async () => {
    const all = (await deals.listDeals(s.broker)).map((d) => d.address).sort();
    expect(all).toEqual(["12 Elm St", "418 Prairie Ave", "Harlan Farm, 160 acres"]);
    expect((await deals.listDeals(s.broker, "mine")).map((d) => d.address)).not.toContain("12 Elm St");
    const d3 = await deals.getDealForBroker(s.broker, s.d3);
    expect(d3.agent?.name).toBe("Marco Diaz");
  });

  it("only the owner or an admin can reassign a deal, and only within the brokerage", async () => {
    await expectStatus(deals.updateDeal(s.marco, s.d3, { brokerId: s.broker.userId }), 403);
    await deals.updateDeal(s.broker, s.d3, { brokerId: s.broker.userId });
    expect((await deals.listDeals(s.marco)).map((d) => d.address)).toEqual([]);
    await deals.updateDeal(s.broker, s.d3, { brokerId: s.marco.userId });
    await expectStatus(deals.updateDeal(s.broker, s.d3, { brokerId: s.olivia.userId }), 403);
  });

  it("an agent can't create a deal for someone else", async () => {
    await expect(deals.createDeal(s.marco, { address: "x", brokerId: s.broker.userId })).rejects.toThrow(/row-level security/);
  });
});

describe("Brokerages are sealed from each other", () => {
  it("another brokerage's owner sees nothing, even with hand-written SQL", async () => {
    expect((await deals.listDeals(s.olivia)).map((d) => d.address)).toEqual(["9 Pine Rd"]);
    await expectStatus(deals.getDealForBroker(s.olivia, s.d1), 404);
    await withUser(s.olivia.userId, async (db) => {
      for (const t of ["deals", "documents", "doc_passages", "messages", "activity", "deal_people", "checklist_items", "signature_requests"]) {
        const col = t === "deals" ? "firm_id" : null;
        const r = col
          ? await db.query(`select count(*)::int as n from ${t} where ${col} = $1`, [s.firmId])
          : await db.query(`select count(*)::int as n from ${t} where deal_id = any($1::uuid[])`, [[s.d1, s.d2, s.d3]]);
        expect(r.rows[0].n, t).toBe(0);
      }
      expect((await db.query("select count(*)::int as n from users where email like '%@ruiz.test' or email like '%@client.test'")).rows[0].n).toBe(0);
      expect((await db.query("select count(*)::int as n from firms where id = $1", [s.firmId])).rows[0].n).toBe(0);
    });
  });

  it("a client sees their broker's brokerage name, and only that one", async () => {
    const page = await door.getDoor(s.walter, s.d1);
    expect(page.broker.firm).toBe("Ruiz Land & Commercial");
    await withUser(s.walter.userId, async (db) => {
      expect((await db.query("select name from firms")).rows.map((r) => r.name)).toEqual(["Ruiz Land & Commercial"]);
    });
  });
});

describe("Team management", () => {
  it("agents can't invite; admins invite agents; only the owner makes admins", async () => {
    await expectStatus(team.inviteAgent(s.marco, { email: "new1@ruiz.test" }), 403);
    await team.updateMember(s.broker, s.marco.userId, { role: "admin" });
    await team.inviteAgent(s.marco, { email: "new2@ruiz.test" });
    await expectStatus(team.inviteAgent(s.marco, { email: "new3@ruiz.test", role: "admin" }), 403);
    await expectStatus(team.updateMember(s.marco, s.broker.userId, { active: false }), 403); // nobody can touch the owner
    await team.updateMember(s.broker, s.marco.userId, { role: "agent" });
  });

  it("an invitation creates an agent in that brokerage; it works once", async () => {
    const token = await auth.createBrokerInvite(s.firmId, s.broker.userId, "lee@ruiz.test", "agent");
    const info = await auth.getBrokerInvite(token);
    expect(info.firm_name).toBe("Ruiz Land & Commercial");
    await auth.acceptBrokerInvite(token, { name: "Lee Agent", password: "agent-password-1" });
    await expectStatus(auth.acceptBrokerInvite(token, { name: "Again", password: "agent-password-1" }), 404);
    const lee = (await adminPool().query("select firm_id, firm_role from users where email = 'lee@ruiz.test'")).rows[0];
    expect(lee).toEqual({ firm_id: s.firmId, firm_role: "agent" });
  });

  it("deactivating an agent signs them out and blocks sign-in; their deals stay with the brokerage", async () => {
    const temp = await addAgent(s.firmId, s.broker.userId, "temp@ruiz.test", "Temp Agent");
    await deals.createDeal(temp, { address: "1 Temp Way" });
    const { token } = await auth.login("temp@ruiz.test", "agent-password-1");
    await team.updateMember(s.broker, temp.userId, { active: false });
    expect(await auth.getSessionUser(token)).toBeNull();
    await expectStatus(auth.login("temp@ruiz.test", "agent-password-1"), 401);
    expect((await deals.listDeals(s.broker)).map((d) => d.address)).toContain("1 Temp Way");
  });

  it("a suspended brokerage's brokers can't sign in or use existing sessions", async () => {
    const { token } = await auth.login("olivia@otherside.test", "broker-password-3");
    await adminPool().query("update firms set status = 'suspended' where id = $1", [s.otherFirmId]);
    expect(await auth.getSessionUser(token)).toBeNull();
    await expectStatus(auth.login("olivia@otherside.test", "broker-password-3"), 401);
    await expect(deals.listDeals(s.olivia)).rejects.toMatchObject({ status: 403 });
    await adminPool().query("update firms set status = 'active' where id = $1", [s.otherFirmId]);
  });

  it("brokers in a brokerage see each other's names; clients don't see other agents", async () => {
    await withUser(s.marco.userId, async (db) => {
      expect((await db.query("select name from users where email = 'dana@ruiz.test'")).rows.length).toBe(1);
    });
    await withUser(s.erin.userId, async (db) => {
      expect((await db.query("select name from users where role = 'broker'")).rows.map((r) => r.name)).toEqual(["Marco Diaz"]);
    });
  });
});
