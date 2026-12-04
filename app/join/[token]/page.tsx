"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api } from "@/lib/client";
import { CenterBox } from "@/components/Shell";

interface Invite { email: string; firm_role: string; firm_name: string; invited_by_name: string }

export default function JoinPage() {
  const { token } = useParams<{ token: string }>();
  const [inv, setInv] = useState<Invite | null>(null);
  const [f, setF] = useState({ name: "", phone: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Invite>(`join/${token}`).then(setInv, (e) => setError(e.message)); }, [token]);
  if (!inv) return <CenterBox title={error ? "This invitation isn’t working" : "One moment…"} sub={error || undefined} />;
  return (
    <CenterBox title={`Join ${inv.firm_name}`} sub={`${inv.invited_by_name} invited you to Doorstep${inv.firm_role === "admin" ? " as an admin" : ""}.`}>
      {error && <div className="err">{error}</div>}
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError("");
        try { await api(`join/${token}`, { body: f }); window.location.href = "/broker"; }
        catch (err) { setError((err as Error).message); setBusy(false); }
      }}>
        <div className="fld"><label>Email</label><input value={inv.email} disabled /></div>
        <div className="two">
          <div className="fld"><label htmlFor="n">Your name</label><input id="n" required autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="fld"><label htmlFor="p">Phone clients can call</label><input id="p" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        </div>
        <div className="fld"><label htmlFor="pw">Choose a password (at least 10 characters)</label><input id="pw" type="password" minLength={10} required autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></div>
        <button className="btn p wide" disabled={busy}>Create my account</button>
      </form>
    </CenterBox>
  );
}
