// Staff console: allow-listed accounts with an authenticator app, and the
// switches staff use (suspend, comp), all recorded in an append-only log.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetDb, scenario, expectStatus } from "./helpers";
import { closePools, adminPool, withUser } from "../lib/db";
import * as auth from "../lib/auth";
import * as staffAuth from "../lib/staff-auth";
import * as staff from "../lib/services/staff";
import * as door from "../lib/services/door";
import { totpCode } from "../lib/crypto";
import { outbox } from "../lib/adapters/email";

let s: Awaited<ReturnType<typeof scenario>>;
const PW = "staff-password-123";
const lastStaffLink = (email: string) => [...outbox].reverse().find((m) => m.to === email && /\/staff\/setup\//.test(m.text))?.text.match(/\/staff\/setup\/([\w-]+)/)?.[1];

beforeAll(async () => {
  process.env.STAFF_EMAILS = "sam@doorstep.test, other@doorstep.test";
  await resetDb();
  s = await scenario();
});
afterAll(async () => { delete process.env.STAFF_EMAILS; await closePools(); });

describe("Staff accounts", () => {
  it("only emails on STAFF_EMAILS get a setup link, and it creates the account once", async () => {
    await staffAuth.requestStaffLink("stranger@evil.test", "10.0.0.1");
    expect(lastStaffLink("stranger@evil.test")).toBeUndefined();
    await staffAuth.requestStaffLink("Sam@Doorstep.test", "10.0.0.1");
    const token = lastStaffLink("sam@doorstep.test")!;
    expect((await staffAuth.staffLinkInfo(token)).kind).toBe("setup");
    await expectStatus(staffAuth.useStaffLink(token, { name: "Sam", password: "short-pw" }), 400);
    const r = await staffAuth.useStaffLink(token, { name: "Sam", password: PW });
    expect(r.mfaRequired).toBe(false);
    await expectStatus(staffAuth.useStaffLink(token, { name: "Sam", password: PW }), 400); // one use only
  });

  it("brokers can't sign in to the console, and staff accounts can't sign in as brokers", async () => {
    await expectStatus(staffAuth.staffLogin("dana@ruiz.test", "broker-password-1"), 401);
    await expectStatus(auth.login("sam@doorstep.test", PW), 401);
  });

  it("with an authenticator app on, a password alone isn't enough", async () => {
    const { token } = await staffAuth.staffLogin("sam@doorstep.test", PW);
    const me = (await staffAuth.getStaffUser(token))!;
    const { secret } = staffAuth.staffTotpBegin(me);
    await staffAuth.staffTotpConfirm(me, totpCode(secret));
    const second = await staffAuth.staffLogin("sam@doorstep.test", PW);
    expect(second.mfaRequired).toBe(true);
    expect((await staffAuth.getStaffUser(second.token))!.mfaPassed).toBe(false);
    await expectStatus(staffAuth.staffVerifyMfa(second.token, "000000"), 401);
    await staffAuth.staffVerifyMfa(second.token, totpCode(secret));
    expect((await staffAuth.getStaffUser(second.token))!.mfaPassed).toBe(true);
  });

  it("taking an email off STAFF_EMAILS locks that person out at once", async () => {
    const { token } = await staffAuth.staffLogin("sam@doorstep.test", PW);
    expect(await staffAuth.getStaffUser(token)).not.toBeNull();
    process.env.STAFF_EMAILS = "other@doorstep.test";
    expect(await staffAuth.getStaffUser(token)).toBeNull();
    await expectStatus(staffAuth.staffLogin("sam@doorstep.test", PW), 401);
    process.env.STAFF_EMAILS = "sam@doorstep.test, other@doorstep.test";
  });

  it("the web app's database role can't read staff accounts or the staff log", async () => {
    await expect(withUser(s.broker.userId, (db) => db.query("select * from staff_users"))).rejects.toThrow(/permission denied/);
    await expect(withUser(s.broker.userId, (db) => db.query("select * from staff_audit"))).rejects.toThrow(/permission denied/);
  });
});

describe("Running the brokerages", () => {
  let c: staff.StaffCtx;
  beforeAll(async () => {
    const { token } = await staffAuth.staffLogin("sam@doorstep.test", PW);
    c = { staff: (await staffAuth.getStaffUser(token))!, ip: "127.0.0.1" };
  });

  it("lists every brokerage with its owner, team size and status", async () => {
    const { firms } = await staff.listFirms();
    const ruiz = firms.find((f) => f.id === s.firmId)!;
    expect(ruiz).toMatchObject({ name: "Ruiz Land & Commercial", owner_email: "dana@ruiz.test", active_brokers: 2, active_deals: 3, state: "free" });
    expect((await staff.listFirms("otherside")).firms.map((f) => f.name)).toEqual(["Otherside Realty"]);
    const detail = await staff.getFirm(s.firmId);
    expect(detail.members.map((m) => m.email).sort()).toEqual(["dana@ruiz.test", "marco@ruiz.test"]);
    expect(JSON.stringify(detail)).not.toMatch(/Zebra note|listing\.pdf/); // never deal contents
  });

  it("every action needs a reason", async () => {
    await expectStatus(staff.suspend(c, s.otherFirmId, " "), 400);
  });

  it("suspending signs the brokerage's brokers out and keeps them out; clients keep their pages", async () => {
    const olivia = await auth.login("olivia@otherside.test", "broker-password-3");
    await staff.suspend(c, s.firmId, "Testing suspension");
    expect(await auth.getSessionUser(olivia.token)).not.toBeNull(); // other brokerages untouched
    await expectStatus(auth.login("dana@ruiz.test", "broker-password-1"), 401);
    const sessions = await adminPool().query(
      "select count(*)::int as n from sessions s join users u on u.id = s.user_id where u.firm_id = $1 and s.revoked_at is null and s.kind = 'broker'", [s.firmId]);
    expect(sessions.rows[0].n).toBe(0);
    expect((await door.getDoor(s.walter, s.d1)).deal.address).toBe("418 Prairie Ave");
    await staff.unsuspend(c, s.firmId, "Done testing");
    await auth.login("dana@ruiz.test", "broker-password-1");
  });

  it("comping a brokerage gives it free use, and every action is in the append-only staff log", async () => {
    await staff.setComped(c, s.otherFirmId, true, "Pilot partner");
    expect((await staff.getFirm(s.otherFirmId)).firm.state).toBe("comped");
    const log = (await staff.getFirm(s.firmId)).log.map((l) => l.action);
    expect(log).toEqual(["firm.unsuspend", "firm.suspend"]);
    await expect(adminPool().query("update staff_audit set action = 'x'")).rejects.toThrow(/append-only/);
    await expect(adminPool().query("delete from staff_audit")).rejects.toThrow(/append-only/);
  });
});
