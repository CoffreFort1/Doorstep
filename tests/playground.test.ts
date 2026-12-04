import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { env } from "../lib/env";
import { checkOrigin } from "../lib/http";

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

describe("Cross-site check behind Codespaces port forwarding", () => {
  const savedUrl = process.env.APP_URL;
  beforeEach(() => { process.env.APP_URL = "https://demo-3000.app.github.dev"; });
  afterEach(() => { if (savedUrl === undefined) delete process.env.APP_URL; else process.env.APP_URL = savedUrl; });
  const post = (origin: string) => new NextRequest("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: { origin, "x-forwarded-host": "demo-3000.app.github.dev" },
  });
  it("accepts the localhost Origin that Codespaces forwarding sends, in the playground", () => {
    process.env.PLAYGROUND = "true"; process.env.RESEND_API_KEY = "";
    expect(() => checkOrigin(post("http://localhost:3000"))).not.toThrow();
  });
  it("still blocks a localhost Origin outside the playground", () => {
    delete process.env.PLAYGROUND;
    expect(() => checkOrigin(post("http://localhost:3000"))).toThrow("Cross-site request blocked");
  });
  it("still blocks other sites in the playground", () => {
    process.env.PLAYGROUND = "true"; process.env.RESEND_API_KEY = "";
    expect(() => checkOrigin(post("https://evil.example"))).toThrow("Cross-site request blocked");
  });
});
