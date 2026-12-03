"use client";
import { useState } from "react";
import { useParams } from "next/navigation";
import { api } from "@/lib/client";
import { CenterBox } from "@/components/Shell";

export default function ResetPage() {
  const { token } = useParams<{ token: string }>();
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  if (done) return <CenterBox title="Password changed" sub="You’ve been signed out everywhere. Sign in with your new password."><a className="btn p" href="/login">Sign in</a></CenterBox>;
  return (
    <CenterBox title="Choose a new password">
      {error && <div className="err">{error}</div>}
      <form onSubmit={async (e) => { e.preventDefault(); setError(""); try { await api("auth/reset", { body: { token, password } }); setDone(true); } catch (err) { setError((err as Error).message); } }}>
        <div className="fld"><label htmlFor="pw">New password (at least 10 characters)</label><input id="pw" type="password" minLength={10} required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        <button className="btn p wide">Save password</button>
      </form>
    </CenterBox>
  );
}
