"use client";
import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/client";
import { CenterBox, usePlayground } from "@/components/Shell";

function StaffLoginInner() {
  const sp = useSearchParams();
  const pg = usePlayground();
  const next = sp.get("next")?.startsWith("/staff") ? sp.get("next")! : "/staff";
  const [step, setStep] = useState<"password" | "mfa" | "link" | "sent">(sp.get("step") === "mfa" ? "mfa" : "password");
  const [f, setF] = useState({ email: "", password: "", code: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); } catch (e) { setError((e as Error).message); } setBusy(false); };

  return (
    <CenterBox title="Staff sign-in" sub="For Doorstep staff only. Brokers sign in at the regular sign-in page.">
      {error && <div className="err">{error}</div>}
      {step === "password" && (
        <form onSubmit={(e) => { e.preventDefault(); run(async () => {
          const r = await api<{ mfaRequired: boolean }>("staff/login", { body: { email: f.email, password: f.password }, quiet401: true });
          if (r.mfaRequired) setStep("mfa"); else window.location.href = next;
        }); }}>
          <div className="fld"><label htmlFor="e">Email</label><input id="e" type="email" required autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <div className="fld"><label htmlFor="p">Password</label><input id="p" type="password" required autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></div>
          <button className="btn p wide" disabled={busy}>Sign in</button>
          <p className="small" style={{ marginTop: 12 }}><button type="button" className="linkbtn" onClick={() => setStep("link")}>First time, or forgot your password?</button></p>
          {pg?.enabled && pg.staffEmail && <div className="lock" style={{ marginTop: 12 }}><b>Test playground.</b>{" "}
            <button type="button" className="linkbtn" onClick={() => run(async () => { await api("staff/login", { body: { email: pg.staffEmail, password: pg.password }, quiet401: true }); window.location.href = next; })}>Sign in as the demo staff member</button></div>}
        </form>
      )}
      {step === "mfa" && (
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api("staff/mfa", { body: { code: f.code }, quiet401: true }); window.location.href = next; }); }}>
          <p>Enter the 6-digit code from your authenticator app.</p>
          <input className="codein" inputMode="numeric" autoComplete="one-time-code" autoFocus value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} aria-label="Code" />
          <button className="btn p wide" style={{ marginTop: 12 }} disabled={busy}>Continue</button>
        </form>
      )}
      {step === "link" && (
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api("staff/link", { body: { email: f.email } }); setStep("sent"); }); }}>
          <p>Enter your work email. If it’s on the staff list, we’ll email you a link to set up your account or choose a new password.</p>
          <div className="fld"><label htmlFor="le">Email</label><input id="le" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <button className="btn p wide" disabled={busy}>Email me a link</button>
          <p className="small" style={{ marginTop: 12 }}><button type="button" className="linkbtn" onClick={() => setStep("password")}>Back to sign-in</button></p>
        </form>
      )}
      {step === "sent" && <p>If <b>{f.email}</b> is on the staff list, a link is on its way. It works for 30 minutes.</p>}
    </CenterBox>
  );
}

export default function StaffLogin() { return <Suspense><StaffLoginInner /></Suspense>; }
