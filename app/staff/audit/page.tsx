"use client";
import { useEffect, useState } from "react";
import { api, fmtT } from "@/lib/client";

interface Row { id: number; action: string; detail: Record<string, unknown>; created_at: string; firm_id: string | null; firm_name: string | null; staff_name: string | null }

export default function StaffAudit() {
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => { api<Row[]>("staff/audit").then(setRows); }, []);
  if (!rows) return null;
  return (
    <main className="cwrap" style={{ maxWidth: 980 }}>
      <h1 style={{ fontSize: 30, marginBottom: 6 }}>Staff log</h1>
      <p className="muted" style={{ marginBottom: 14 }}>Everything staff have done, newest first. It can’t be edited or deleted.</p>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table className="tbl">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Brokerage</th><th>Reason</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{fmtT(r.created_at)}</td><td>{r.staff_name}</td><td>{r.action.replace("firm.", "")}</td>
                <td>{r.firm_id ? <a href={`/staff/firms/${r.firm_id}`}>{r.firm_name}</a> : "—"}</td><td>{String(r.detail?.reason ?? "")}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="muted">Nothing yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </main>
  );
}
