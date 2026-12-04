"use client";
import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/client";
import { CenterBox, usePlayground } from "@/components/Shell";

const safeNext = (n: string | null) => (n && n.startsWith("/broker") ? n : "/broker");

function LoginInner() {
  const sp = useSearchParams();
  const next = safeNext(sp.get("next"));
  const pg = usePlayground();
  const [step, setStep] = useState<"password" | "mfa" | "magic" | "sent">(sp.get("step") === "mfa" ? "mfa" : "password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState(sp.get("error") === "link" ? "That sign-in link has expired or was already used." : "");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const signIn = (e: string, p: string) => run(async () => {
    const r = await api<{ mfaRequired: boolean }>("auth/login", { body: { email: e, password: p } });
    if (r.mfaRequired) setStep("mfa"); else window.location.href = next;
  });

  if (step === "mfa") return (
    <CenterBox title="Two-step sign-in" sub="Enter the 6-digit code from your authenticator app.">
      {error && <div className="err">{error}</div>}
      <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api("auth/mfa", { body: { code } }); window.location.href = next; }); }}>
        <input className="codein" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} aria-label="Code" />
        <button className="btn p wide" style={{ marginTop: 12 }} disabled={busy}>Verify</button>
      </form>
    </CenterBox>
  );
  if (step === "sent") return <CenterBox title="Check your email" sub={`If ${email} is the broker account, a sign-in link is on its way.`}><button className="linkbtn" onClick={() => setStep("password")}>Back</button></CenterBox>;

  return (
    <CenterBox title="Broker sign-in" sub={<>Clients: use the link in your email from your broker. You don’t need a password.</>}>
      <p className="small" style={{ marginTop: -6 }}>New brokerage? <a href="/signup">Create an account</a>. Invited by your brokerage? Use the link in your invitation email.</p>
      {error && <div className="err">{error}</div>}
      <form onSubmit={(e) => {
        e.preventDefault();
        if (step === "magic") run(async () => { await api("auth/magic-link", { body: { email } }); setStep("sent"); });
        else signIn(email, password);
      }}>
        <div className="fld"><label htmlFor="em">Email</label><input id="em" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        {step === "password" && <div className="fld">
          <div className="spread"><label htmlFor="pw">Password</label><a className="small" href="/reset">Forgot password?</a></div>
          <input id="pw" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>}
        <button className="btn p wide" disabled={busy}>{step === "magic" ? "Email me a sign-in link" : "Sign in"}</button>
      </form>
      <p className="small" style={{ marginTop: 14 }}>
        <button className="linkbtn" onClick={() => setStep(step === "magic" ? "password" : "magic")}>{step === "magic" ? "Use my password" : "Email me a sign-in link instead"}</button>
      </p>
      {pg?.enabled && pg.brokerEmail && (
        <div className="lock" style={{ marginTop: 16 }}>
          <b>Test playground.</b> Sign in as a demo broker, or open a client’s link from the <a href="/dev/mailbox" target="_blank" rel="noopener">mailbox</a>.
          <div className="btns" style={{ marginTop: 8 }}>
            <button className="btn p" onClick={() => signIn(pg.brokerEmail!, pg.password!)}>Dana (brokerage owner)</button>
            {pg.agentEmail && <button className="btn" onClick={() => signIn(pg.agentEmail!, pg.password!)}>Marco (agent)</button>}
          </div>
          {pg.staffEmail && <p className="small" style={{ marginTop: 8 }}>Doorstep staff: <a href="/staff/login">staff console</a> ({pg.staffEmail}, password {pg.password}).</p>}
        </div>
      )}
    </CenterBox>
  );
}

export default function LoginPage() { return <Suspense><LoginInner /></Suspense>; }
