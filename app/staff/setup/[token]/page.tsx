"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api } from "@/lib/client";
import { CenterBox } from "@/components/Shell";

export default function StaffSetup() {
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = useState<{ email: string; kind: "setup" | "reset" } | null>(null);
  const [f, setF] = useState({ name: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<{ email: string; kind: "setup" | "reset" }>(`staff/link/${token}`).then(setInfo).catch((e) => setError(e.message)); }, [token]);

  if (!info) return <CenterBox title="Staff account">{error ? <div className="err">{error}</div> : null}<p><a href="/staff/login">Go to staff sign-in</a></p></CenterBox>;
  return (
    <CenterBox title={info.kind === "setup" ? "Set up your staff account" : "Choose a new password"} sub={info.email}>
      {error && <div className="err">{error}</div>}
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError("");
        try {
          const r = await api<{ mfaRequired: boolean }>(`staff/link/${token}`, { body: f });
          window.location.href = r.mfaRequired ? "/staff/login?step=mfa" : "/staff/account?setup=mfa";
        } catch (err) { setError((err as Error).message); setBusy(false); }
      }}>
        {info.kind === "setup" && <div className="fld"><label htmlFor="n">Your name</label><input id="n" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>}
        <div className="fld"><label htmlFor="p">Password (at least 12 characters)</label><input id="p" type="password" required minLength={12} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></div>
        <button className="btn p wide" disabled={busy}>{info.kind === "setup" ? "Create account" : "Save password"}</button>
      </form>
    </CenterBox>
  );
}
