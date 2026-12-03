"use client";
import { useState } from "react";
import { api } from "@/lib/client";
import { CenterBox } from "@/components/Shell";

export default function ResetRequestPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  if (sent) return <CenterBox title="Check your email" sub={`If ${email} is the broker account, a link to choose a new password is on its way (valid 30 minutes).`}><a href="/login">Back to sign in</a></CenterBox>;
  return (
    <CenterBox title="Reset your password">
      <form onSubmit={async (e) => { e.preventDefault(); await api("auth/reset-request", { body: { email } }); setSent(true); }}>
        <div className="fld"><label htmlFor="em">Email</label><input id="em" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <button className="btn p wide">Send reset link</button>
      </form>
    </CenterBox>
  );
}
