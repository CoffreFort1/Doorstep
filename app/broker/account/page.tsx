"use client";
import { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/client";

interface Me { id: string; email: string; name: string; firm: string | null; phone: string | null; totpEnabled: boolean; mfaRequired: boolean }

function AccountInner() {
  const sp = useSearchParams();
  const [me, setMe] = useState<Me | null>(null);
  const [profile, setProfile] = useState({ name: "", firm: "", phone: "" });
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [pw, setPw] = useState({ current: "", next: "" });
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const load = () => api<Me>("me").then((m) => { setMe(m); setProfile({ name: m.name, firm: m.firm ?? "", phone: m.phone ?? "" }); });
  useEffect(() => { load(); }, []);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setError(""); setMsg(""); try { await fn(); setMsg(ok); await load(); } catch (e) { setError((e as Error).message); } };
  if (!me) return null;
  return (
    <main className="cwrap" style={{ maxWidth: 680 }}>
      <h1 style={{ fontSize: 30, marginBottom: 14 }}>Account</h1>
      {sp.get("setup") === "mfa" && !me.totpEnabled && <div className="lock" style={{ background: "var(--waitbg)", color: "var(--wait)" }}>Turn on two-step sign-in to start using Doorstep. It protects your clients’ documents if your password ever leaks.</div>}
      {msg && <div className="okmsg">{msg}</div>}
      {error && <div className="err">{error}</div>}

      <section className="panel">
        <h2>What clients see</h2>
        <form onSubmit={(e) => { e.preventDefault(); run(() => api("me", { method: "PATCH", body: profile }), "Saved."); }}>
          <div className="fld"><label htmlFor="n">Your name</label><input id="n" required value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} /></div>
          <div className="two">
            <div className="fld"><label htmlFor="f">Firm</label><input id="f" value={profile.firm} onChange={(e) => setProfile({ ...profile, firm: e.target.value })} /></div>
            <div className="fld"><label htmlFor="p">Phone (the “Call” button)</label><input id="p" type="tel" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} /></div>
          </div>
          <button className="btn p">Save</button>
        </form>
      </section>

      <section className="panel">
        <div className="spread"><h2 style={{ margin: 0 }}>Two-step sign-in</h2><span className={`badge ${me.totpEnabled ? "ok" : ""}`}>{me.totpEnabled ? "On" : "Off"}</span></div>
        <p className="muted">Each sign-in also asks for a 6-digit code from an authenticator app (1Password, Google Authenticator, Authy).</p>
        {!me.totpEnabled && !setup && <button className="btn p" onClick={async () => setSetup(await api("auth/totp/setup", { method: "POST" }))}>Turn on</button>}
        {setup && <div>
          <p>1. In your authenticator app, add an account with this key:</p>
          <code style={{ display: "block", padding: 12, background: "var(--soft)", borderRadius: 10, fontSize: 18, letterSpacing: ".08em", wordBreak: "break-all" }}>{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
          <p className="small">On your phone? <a href={setup.otpauthUrl}>Tap to add it</a>.</p>
          <p>2. Enter the 6-digit code it shows:</p>
          <div className="row"><input className="codein" style={{ maxWidth: 220, fontSize: 24 }} inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Code" />
            <button className="btn p" onClick={() => run(async () => { await api("auth/totp/enable", { body: { code } }); setSetup(null); setCode(""); }, "Two-step sign-in is on.")}>Confirm</button></div>
        </div>}
        {me.totpEnabled && !me.mfaRequired && <div className="row"><input className="codein" style={{ maxWidth: 220, fontSize: 24 }} inputMode="numeric" placeholder="Code" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Code" />
          <button className="btn" onClick={() => run(async () => { await api("auth/totp/disable", { body: { code } }); setCode(""); }, "Two-step sign-in is off.")}>Turn off</button></div>}
      </section>

      <section className="panel">
        <h2>Password</h2>
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api("auth/password", { body: pw }); setPw({ current: "", next: "" }); }, "Password changed. Other devices were signed out."); }}>
          <div className="two">
            <div className="fld"><label htmlFor="c">Current</label><input id="c" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></div>
            <div className="fld"><label htmlFor="x">New (10+ characters)</label><input id="x" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></div>
          </div>
          <button className="btn">Change password</button>
        </form>
      </section>

      <section className="panel">
        <h2>Sessions</h2>
        <p className="muted">You’re signed out after a period of inactivity. Lost a laptop or phone? Sign out everywhere.</p>
        <button className="btn" onClick={async () => { await api("auth/logout-all", { method: "POST" }); window.location.href = "/login"; }}>Sign out of all devices</button>
      </section>
    </main>
  );
}

export default function AccountPage() { return <Suspense><AccountInner /></Suspense>; }
