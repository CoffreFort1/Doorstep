import { describe, it, expect, afterEach } from "vitest";
import { env } from "../lib/env";

const saved = { PLAYGROUND: process.env.PLAYGROUND, RESEND_API_KEY: process.env.RESEND_API_KEY };
afterEach(() => { Object.assign(process.env, saved); if (saved.PLAYGROUND === undefined) delete process.env.PLAYGROUND; });

describe("Playground mode (shows emails and demo logins)", () => {
  it("is off unless PLAYGROUND=true", () => {
    delete process.env.PLAYGROUND;
    expect(env.playground).toBe(false);
    process.env.PLAYGROUND = "1";
    expect(env.playground).toBe(false);
  });
  it("is on when PLAYGROUND=true and no real email is configured", () => {
    process.env.PLAYGROUND = "true"; process.env.RESEND_API_KEY = "";
    expect(env.playground).toBe(true);
  });
  it("switches itself off when real email is configured, so links never leak on a real server", () => {
    process.env.PLAYGROUND = "true"; process.env.RESEND_API_KEY = "re_live_key";
    expect(env.playground).toBe(false);
  });
});
