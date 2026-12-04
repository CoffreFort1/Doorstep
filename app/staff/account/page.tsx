"use client";
import { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/client";

interface Me { email: string; name: string; totpEnabled: boolean; mfaRequired: boolean }

function Inner() {
  const sp = useSearchParams();
  const [me, setMe] = useState<Me | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState(""); const [error, setError] = useState("");
  const load = () => api<Me>("staff/me").then(setMe);
  useEffect(() => { load(); }, []);
  if (!me) return null;
  return (
    <main className="cwrap" style={{ maxWidth: 680 }}>
      <h1 style={{ fontSize: 30, marginBottom: 14 }}>Staff account</h1>
      {sp.get("setup") === "mfa" && !me.totpEnabled && me.mfaRequired && <div className="lock" style={{ background: "var(--waitbg)", color: "var(--wait)" }}>Set up your authenticator app to open the staff console.</div>}
      {msg && <div className="okmsg">{msg}</div>}
      {error && <div className="err">{error}</div>}
      <section className="panel">
        <p><b>{me.name}</b> · {me.email}</p>
      </section>
      <section className="panel">
        <div className="spread"><h2 style={{ margin: 0 }}>Authenticator app</h2><span className={`badge ${me.totpEnabled ? "ok" : ""}`}>{me.totpEnabled ? "On" : "Off"}</span></div>
        <p className="muted">Each sign-in asks for a 6-digit code from an authenticator app (1Password, Google Authenticator, Authy).{me.mfaRequired ? " Required for staff." : " Optional in the test playground."}</p>
        {!me.totpEnabled && !setup && <button className="btn p" onClick={async () => setSetup(await api("staff/totp/setup", { method: "POST" }))}>Set up</button>}
        {setup && <div>
          <p>1. In your authenticator app, add an account with this key:</p>
          <code style={{ display: "block", padding: 12, background: "var(--soft)", borderRadius: 10, fontSize: 18, letterSpacing: ".08em", wordBreak: "break-all" }}>{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
          <p className="small">On your phone? <a href={setup.otpauthUrl}>Tap to add it</a>.</p>
          <p>2. Enter the 6-digit code it shows:</p>
          <div className="row"><input className="codein" style={{ maxWidth: 220, fontSize: 24 }} inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Code" />
            <button className="btn p" onClick={async () => { setError(""); try { await api("staff/totp/enable", { body: { code } }); setSetup(null); setCode(""); setMsg("Authenticator app is on."); await load(); } catch (e) { setError((e as Error).message); } }}>Confirm</button></div>
        </div>}
        {me.totpEnabled && <p><a href="/staff">Go to the staff console</a></p>}
      </section>
    </main>
  );
}

export default function StaffAccount() { return <Suspense><Inner /></Suspense>; }
