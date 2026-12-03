"use client";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/client";
import { CenterBox } from "@/components/Shell";
import { Suspense } from "react";

function SetupInner() {
  const key = useSearchParams().get("key") ?? "";
  const [needed, setNeeded] = useState<boolean | null>(null);
  const [f, setF] = useState({ name: "", firm: "", phone: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<{ needsSetup: boolean }>("setup").then((r) => setNeeded(r.needsSetup)); }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  if (needed === null) return null;
  if (!needed) return <CenterBox title="Already set up" sub="This Doorstep has its broker account."><a className="btn p" href="/login">Sign in</a></CenterBox>;
  return (
    <CenterBox title="Set up Doorstep" sub="Create the broker account. This is done once; clients never need a password.">
      {error && <div className="err">{error}</div>}
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError("");
        try { await api("setup", { body: { ...f, setupKey: key } }); window.location.href = "/broker"; }
        catch (err) { setError((err as Error).message); setBusy(false); }
      }}>
        <div className="fld"><label htmlFor="n">Your name</label><input id="n" required autoComplete="name" value={f.name} onChange={set("name")} /></div>
        <div className="two">
          <div className="fld"><label htmlFor="fm">Firm</label><input id="fm" value={f.firm} onChange={set("firm")} /></div>
          <div className="fld"><label htmlFor="ph">Phone clients can call</label><input id="ph" type="tel" autoComplete="tel" value={f.phone} onChange={set("phone")} /></div>
        </div>
        <div className="fld"><label htmlFor="em">Email</label><input id="em" type="email" required autoComplete="email" value={f.email} onChange={set("email")} /></div>
        <div className="fld"><label htmlFor="pw">Password (at least 10 characters)</label><input id="pw" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={set("password")} /></div>
        <button className="btn p wide" disabled={busy}>Create broker account</button>
      </form>
    </CenterBox>
  );
}

export default function SetupPage() { return <Suspense><SetupInner /></Suspense>; }
