"use client";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { api, fmtD } from "@/lib/client";
import { useToast } from "@/components/ui";

interface Team {
  firm: { id: string; name: string; phone: string | null };
  me: { id: string; firmRole: "owner" | "admin" | "agent" };
  members: { id: string; name: string; email: string; phone: string | null; firm_role: string; totp_enabled: boolean; disabled_at: string | null; active_deals: number }[];
  invites: { id: string; email: string; firm_role: string; created_at: string; expires_at: string }[];
}
const ROLE: Record<string, string> = { owner: "Owner", admin: "Admin", agent: "Agent" };

interface DS { available: boolean; environment: string; connected: boolean; accountName: string | null; connectedBy: string | null; connectedAt: string | null; needsReconnect: boolean; canManage: boolean }

function DocuSignPanel({ toast }: { toast: (m: string) => void }) {
  const sp = useSearchParams();
  const [ds, setDs] = useState<DS | null>(null);
  const load = useCallback(() => api<DS>("docusign").then(setDs), []);
  useEffect(() => {
    load();
    if (sp.get("docusign") === "connected") toast("DocuSign is connected.");
    if (sp.get("docusign") === "error") toast(`DocuSign wasn’t connected: ${sp.get("message") ?? "please try again"}`);
  }, [load, sp, toast]);
  if (!ds) return null;
  return (
    <section className="panel">
      <div className="spread"><h2 style={{ margin: 0 }}>DocuSign</h2>
        <span className={`badge ${ds.connected && !ds.needsReconnect ? "ok" : ds.needsReconnect ? "wait" : ""}`}>{ds.connected ? (ds.needsReconnect ? "Needs reconnecting" : "Connected") : "Not connected"}</span></div>
      <p className="muted" style={{ fontSize: 16 }}>Agents send documents for signature from a deal. Clients sign right on their Doorstep page, and the signed copy files itself under “Signed”.</p>
      {!ds.available && <p className="small muted">DocuSign isn’t set up on this server yet (the server needs a DocuSign integration key).</p>}
      {ds.connected && <p className="small">Account: <b>{ds.accountName}</b>{ds.connectedBy ? `, connected by ${ds.connectedBy}` : ""}{ds.connectedAt ? ` on ${fmtD(ds.connectedAt)}` : ""}{ds.environment !== "production" ? " · developer sandbox" : ""}</p>}
      {ds.available && ds.canManage && (
        <div className="btns">
          <button className="btn p" onClick={async () => { try { const r = await api<{ url: string }>("docusign/connect", { method: "POST" }); window.location.href = r.url; } catch (e) { toast((e as Error).message); } }}>
            {ds.connected ? "Reconnect DocuSign" : "Connect DocuSign"}</button>
          {ds.connected && <button className="btn" onClick={async () => { if (!confirm("Disconnect DocuSign? Agents won’t be able to send new documents for signature.")) return; await api("docusign", { method: "DELETE" }); toast("Disconnected."); load(); }}>Disconnect</button>}
        </div>
      )}
      {ds.available && !ds.canManage && !ds.connected && <p className="small muted">Ask your brokerage owner or an admin to connect DocuSign.</p>}
    </section>
  );
}

function TeamInner() {
  const [t, setT] = useState<Team | null>(null);
  const [firm, setFirm] = useState({ name: "", phone: "" });
  const [inv, setInv] = useState({ email: "", role: "agent" });
  const [toast, toastNode] = useToast();
  const load = useCallback(() => api<Team>("team").then((x) => { setT(x); setFirm({ name: x.firm.name, phone: x.firm.phone ?? "" }); }), []);
  useEffect(() => { load(); }, [load]);
  if (!t) return null;
  const admin = t.me.firmRole !== "agent";
  const call = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); toast(ok); await load(); } catch (e) { toast((e as Error).message); } };

  return (
    <main className="cwrap" style={{ maxWidth: 820 }}>
      <h1 style={{ fontSize: 30, marginBottom: 14 }}>{t.firm.name}</h1>

      {admin && (
        <section className="panel">
          <h2>Brokerage details</h2>
          <form className="two" onSubmit={(e) => { e.preventDefault(); call(() => api("team", { method: "PATCH", body: firm }), "Saved."); }}>
            <div className="fld"><label htmlFor="fn">Name clients see</label><input id="fn" required value={firm.name} onChange={(e) => setFirm({ ...firm, name: e.target.value })} /></div>
            <div className="fld"><label htmlFor="fp">Office phone (used when an agent has none)</label><input id="fp" type="tel" value={firm.phone} onChange={(e) => setFirm({ ...firm, phone: e.target.value })} /></div>
            <div><button className="btn p">Save</button></div>
          </form>
        </section>
      )}

      <DocuSignPanel toast={toast} />

      <section className="panel">
        <h2>Agents</h2>
        <p className="small muted">Agents see their own deals. Owners and admins see every deal in the brokerage, can reassign deals, invite agents and connect DocuSign.</p>
        {t.members.map((m) => (
          <div key={m.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)", opacity: m.disabled_at ? 0.55 : 1 }}>
            <div className="spread">
              <b>{m.name}{m.id === t.me.id ? " (you)" : ""}</b>
              <span className="row">
                <span className="badge">{ROLE[m.firm_role]}</span>
                {!m.totp_enabled && !m.disabled_at && <span className="badge wait" title="Hasn’t turned on two-step sign-in yet">No two-step</span>}
                {m.disabled_at && <span className="badge">Deactivated</span>}
              </span>
            </div>
            <div className="small muted">{m.email}{m.phone ? ` · ${m.phone}` : ""} · {m.active_deals} active deal{m.active_deals === 1 ? "" : "s"}</div>
            {admin && m.id !== t.me.id && m.firm_role !== "owner" && (
              <div className="row" style={{ marginTop: 6 }}>
                {t.me.firmRole === "owner" && !m.disabled_at && (
                  <button className="mini" onClick={() => call(() => api(`team/members/${m.id}`, { method: "PATCH", body: { role: m.firm_role === "admin" ? "agent" : "admin" } }), "Role changed")}>
                    {m.firm_role === "admin" ? "Make agent" : "Make admin"}</button>
                )}
                {m.disabled_at
                  ? <button className="mini" onClick={() => call(() => api(`team/members/${m.id}`, { method: "PATCH", body: { active: true } }), "Reactivated")}>Reactivate</button>
                  : <button className="mini" onClick={() => confirm(`Deactivate ${m.name}? They’re signed out at once. Their deals stay with the brokerage; reassign them from each deal.`) &&
                      call(() => api(`team/members/${m.id}`, { method: "PATCH", body: { active: false } }), "Deactivated")}>Deactivate</button>}
              </div>
            )}
          </div>
        ))}
      </section>

      {admin && (
        <section className="panel">
          <h2>Invite an agent</h2>
          <form className="row" onSubmit={(e) => { e.preventDefault(); call(async () => { await api("team/invites", { body: inv }); setInv({ ...inv, email: "" }); }, `Invitation sent to ${inv.email}`); }}>
            <input type="email" required placeholder="agent@yourbrokerage.com" aria-label="Email" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })}
              style={{ flex: 1, minWidth: 220, border: "1px solid var(--line)", borderRadius: 10, padding: "10px 12px", background: "var(--bg)" }} />
            {t.me.firmRole === "owner" && (
              <select aria-label="Role" value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 10, background: "var(--bg)" }}>
                <option value="agent">Agent</option><option value="admin">Admin</option>
              </select>
            )}
            <button className="btn p">Send invitation</button>
          </form>
          {t.invites.length > 0 && <>
            <div className="sec">Waiting to join</div>
            {t.invites.map((i) => (
              <div key={i.id} className="spread small" style={{ padding: "6px 0" }}>
                <span>{i.email} · {ROLE[i.firm_role]} · expires {fmtD(i.expires_at)}</span>
                <button className="mini" onClick={() => call(() => api(`team/invites/${i.id}`, { method: "DELETE" }), "Invitation cancelled")}>Cancel</button>
              </div>
            ))}
          </>}
        </section>
      )}
      {toastNode}
    </main>
  );
}

export default function TeamPage() { return <Suspense><TeamInner /></Suspense>; }
