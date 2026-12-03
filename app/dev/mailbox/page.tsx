"use client";
// Test playground only: every email the app "sends" lands here instead.
import { useCallback, useEffect, useState } from "react";
import { fmtT } from "@/lib/client";
import { Brand } from "@/components/ui";

interface Mail { to: string; subject: string; text: string; sentAt: string }

function Linkified({ text }: { text: string }) {
  return <>{text.split(/(https?:\/\/\S+)/g).map((p, i) => /^https?:\/\//.test(p)
    ? <a key={i} href={p.replace(/^https?:\/\/[^/]+/, "")} target="_blank" rel="noopener">{p.replace(/^https?:\/\/[^/]+/, "")}</a>
    : <span key={i}>{p}</span>)}</>;
}

export default function MailboxPage() {
  const [mail, setMail] = useState<Mail[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const load = useCallback(async () => {
    const r = await fetch("/api/playground/mailbox");
    if (!r.ok) { setError("The mailbox only exists in the test playground."); return; }
    setMail(await r.json());
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [load]);
  const shown = (mail ?? []).filter((m) => !filter || m.to.includes(filter.toLowerCase()));
  return (
    <>
      <header className="top"><Brand /><span className="badge wait">Test playground</span></header>
      <main className="cwrap">
        <h1 style={{ fontSize: 30, marginBottom: 6 }}>Mailbox</h1>
        <p className="muted">No real email is sent in the playground. Invitations, client links and 6-digit codes appear here. Open a client link in a private window to be the client.</p>
        {error && <div className="err">{error}</div>}
        <div className="fld"><input placeholder="Filter by recipient, e.g. walter" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
        {mail && shown.length === 0 && <div className="empty">No emails yet.</div>}
        <div style={{ display: "grid", gap: 12 }}>
          {shown.map((m, i) => (
            <div className="panel" key={i}>
              <div className="spread small muted"><span>To <b style={{ color: "var(--ink)" }}>{m.to}</b></span><span>{fmtT(m.sentAt)}</span></div>
              <h2 style={{ fontSize: 19, margin: "6px 0" }}>{m.subject}</h2>
              <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 16 }}><Linkified text={m.text} /></div>
            </div>
          ))}
        </div>
      </main>
    </>
  );
}
