"use client";
import { useEffect, useState } from "react";
import { api, fmtT, fmtD } from "@/lib/client";
import { STATE, stateNote, type FirmRow } from "@/components/StaffUi";

export default function StaffHome() {
  const [data, setData] = useState<{ billingEnabled: boolean; simulated: boolean; totals: Record<string, number>; firms: FirmRow[] } | null>(null);
  const [q, setQ] = useState("");
  const [state, setState] = useState("");
  useEffect(() => {
    const t = setTimeout(() => api(`staff/firms?q=${encodeURIComponent(q)}&state=${state}`).then(setData), 200);
    return () => clearTimeout(t);
  }, [q, state]);
  if (!data) return null;
  const all = Object.values(data.totals).reduce((a, b) => a + b, 0);

  return (
    <main className="cwrap" style={{ maxWidth: 1200 }}>
      <h1 style={{ fontSize: 30, marginBottom: 6 }}>Brokerages</h1>
      <p className="muted" style={{ marginBottom: 14 }}>
        {data.billingEnabled ? (data.simulated ? "Billing is on (simulated Stripe, test playground)." : "Billing is on (Stripe).") : "Billing is off: every brokerage uses Doorstep for free and sign-up needs the invite code."}
      </p>
      <div className="row" style={{ flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <input placeholder="Search brokerage, owner name or email" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 320, maxWidth: "100%" }} aria-label="Search" />
        <div className="role" role="group" aria-label="Filter by status" style={{ marginLeft: 0, flexWrap: "wrap" }}>
          <button aria-pressed={state === ""} onClick={() => setState("")}>All ({all})</button>
          {Object.entries(STATE).filter(([k]) => data.totals[k]).map(([k, [, label]]) =>
            <button key={k} aria-pressed={state === k} onClick={() => setState(k)}>{label} ({data.totals[k]})</button>)}
        </div>
      </div>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table className="tbl">
          <thead><tr><th>Brokerage</th><th>Owner</th><th>Status</th><th>Agents</th><th>Active deals</th><th>Last active</th><th>Signed up</th></tr></thead>
          <tbody>
            {data.firms.map((f) => {
              const [cls, label] = STATE[f.state] ?? ["", f.state];
              return (
                <tr key={f.id} style={{ cursor: "pointer" }} onClick={() => { window.location.href = `/staff/firms/${f.id}`; }}>
                  <td><a href={`/staff/firms/${f.id}`}><b>{f.name}</b></a></td>
                  <td>{f.owner_name}<div className="small muted">{f.owner_email}</div></td>
                  <td><span className={`badge ${cls}`}>{label}</span><div className="small muted">{stateNote(f)}</div></td>
                  <td>{f.active_brokers}{f.billed_seats !== null && f.billed_seats !== f.active_brokers && !f.comped ? <span className="small muted"> (billed {f.billed_seats})</span> : null}</td>
                  <td>{f.active_deals}</td>
                  <td className="nowrap">{f.last_active_at ? fmtT(f.last_active_at) : "—"}</td>
                  <td className="nowrap">{fmtD(f.created_at)}</td>
                </tr>
              );
            })}
            {data.firms.length === 0 && <tr><td colSpan={7} className="muted">No brokerages match.</td></tr>}
          </tbody>
        </table>
      </div>
    </main>
  );
}
