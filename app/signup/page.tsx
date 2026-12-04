"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { CenterBox, usePlayground } from "@/components/Shell";

export default function SignupPage() {
  const [codeRequired, setCodeRequired] = useState(false);
  const [trial, setTrial] = useState(0);
  const pg = usePlayground();
  const [f, setF] = useState({ firmName: "", name: "", phone: "", email: "", password: "", code: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<{ codeRequired: boolean; billing: boolean; trialDays: number }>("signup").then((r) => { setCodeRequired(r.codeRequired); setTrial(r.billing ? r.trialDays : 0); }); }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <CenterBox title="Create your brokerage" sub="You’ll be the owner. Invite your agents after signing up. Clients never need a password.">
      {error && <div className="err">{error}</div>}
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError("");
        try { await api("signup", { body: f }); window.location.href = "/broker"; }
        catch (err) { setError((err as Error).message); setBusy(false); }
      }}>
        <div className="fld"><label htmlFor="fn">Brokerage name</label><input id="fn" required value={f.firmName} onChange={set("firmName")} /></div>
        <div className="two">
          <div className="fld"><label htmlFor="n">Your name</label><input id="n" required autoComplete="name" value={f.name} onChange={set("name")} /></div>
          <div className="fld"><label htmlFor="ph">Phone clients can call</label><input id="ph" type="tel" autoComplete="tel" value={f.phone} onChange={set("phone")} /></div>
        </div>
        <div className="fld"><label htmlFor="em">Work email</label><input id="em" type="email" required autoComplete="email" value={f.email} onChange={set("email")} /></div>
        <div className="fld"><label htmlFor="pw">Password (at least 10 characters)</label><input id="pw" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={set("password")} /></div>
        {codeRequired && <div className="fld"><label htmlFor="cd">Invite code</label><input id="cd" required value={f.code} onChange={set("code")} />
          <span className="small muted">Doorstep is invitation-only for now. {pg?.signupCode ? <>Playground code: <code>{pg.signupCode}</code></> : "Ask us for a code."}</span></div>}
        {trial > 0 && <p className="small muted">Next, you’ll add a card to start a {trial}-day free trial. You won’t be charged until it ends.</p>}
        <button className="btn p wide" disabled={busy}>Create brokerage</button>
      </form>
      <p className="small" style={{ marginTop: 14 }}>Already have an account? <a href="/login">Sign in</a></p>
    </CenterBox>
  );
}
