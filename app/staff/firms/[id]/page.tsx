"use client";
import { useEffect, useState, useCallback } from "react";
import { useParams } from "next/navigation";
import { api, fmtD, fmtT } from "@/lib/client";
import { Dialog } from "@/components/ui";
import { STATE, stateNote } from "@/components/StaffUi";

interface Detail {
  firm: Record<string, any> & { id: string; name: string; status: string; state: string; comped: boolean; graceEndsAt: string | null };
  members: { id: string; name: string; email: string; phone: string | null; firm_role: string; totp_enabled: boolean; disabled_at: string | null; active_deals: number; last_active_at: string | null }[];
  deals: { active: number; closed: number; total: number }; clients: number;
  docusign: { account_name: string; connected_at: string; last_error: string | null } | null;
  log: { id: number; action: string; detail: Record<string, unknown>; created_at: string; staff_name: string | null }[];
  events: { id: string; type: string; received_at: string }[];
  links: { customer: string | null; subscription: string | null };
}
type Action = { path: string; title: string; button: string; danger?: boolean; text: string };

const ACTION_LABEL: Record<string, string> = {
  "firm.suspend": "Suspended", "firm.unsuspend": "Unsuspended", "firm.comp": "Comped", "firm.uncomp": "Comp removed", "firm.billing_refresh": "Re-checked with Stripe",
};

export default function StaffFirm() {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<Detail | null>(null);
  const [act, setAct] = useState<Action | null>(null);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState(""); const [error, setError] = useState("");
  const load = useCallback(() => api<Detail>(`staff/firms/${id}`).then(setD).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  if (!d) return error ? <main className="cwrap"><div className="err">{error}</div></main> : null;
  const f = d.firm;
  const [cls, label] = STATE[f.state] ?? ["", f.state];
  const run = async (path: string, body?: unknown, ok = "Done.") => {
    setError(""); setMsg("");
    try { await api(`staff/firms/${id}/${path}`, { body: body ?? {} }); setMsg(ok); setAct(null); setReason(""); await load(); }
    catch (e) { setError((e as Error).message); }
  };
  const owner = d.members.find((m) => m.firm_role === "owner");

  return (
    <main className="cwrap" style={{ maxWidth: 980 }}>
      <p className="small"><a href="/staff">← All brokerages</a></p>
      <div className="spread" style={{ marginBottom: 6 }}>
        <h1 style={{ fontSize: 30 }}>{f.name}</h1>
        <span className={`badge ${cls}`} style={{ fontSize: 15 }}>{label}</span>
      </div>
      <p className="muted" style={{ marginBottom: 14 }}>Signed up {fmtD(f.created_at)}{owner ? <> · owner {owner.name} (<a href={`mailto:${owner.email}`}>{owner.email}</a>{owner.phone ? `, ${owner.phone}` : ""})</> : null}{f.phone ? ` · office ${f.phone}` : ""}</p>
      {msg && <div className="okmsg">{msg}</div>}
      {error && <div className="err">{error}</div>}
      {f.status === "suspended" && <div className="lock" style={{ background: "color-mix(in srgb,var(--warn) 14%,transparent)", color: "var(--warn)" }}><b>Suspended.</b> Its brokers can’t sign in. Clients can still open their pages. Reason: {f.suspended_reason}</div>}

      <div className="two" style={{ alignItems: "start" }}>
        <section className="panel">
          <h2>Billing</h2>
          <dl className="kv">
            <dt>Access</dt><dd>{label}{stateNote(f as never) ? ` · ${stateNote(f as never)}` : ""}</dd>
            <dt>Stripe status</dt><dd>{f.billing_status}{f.cancel_at_period_end ? " (cancels at period end)" : ""}</dd>
            <dt>Seats billed</dt><dd>{f.billed_seats ?? "—"} <span className="muted">· {d.members.filter((m) => !m.disabled_at).length} active brokers</span></dd>
            {f.trial_ends_at && <><dt>Trial ends</dt><dd>{fmtD(f.trial_ends_at)}</dd></>}
            {f.current_period_end && <><dt>Period ends</dt><dd>{fmtD(f.current_period_end)}</dd></>}
            {f.billing_problem_since && <><dt>Problem since</dt><dd>{fmtD(f.billing_problem_since)}</dd></>}
            {f.comped && <><dt>Comped</dt><dd>{f.comped_reason}</dd></>}
            <dt>Last checked</dt><dd>{f.billing_checked_at ? fmtT(f.billing_checked_at) : "never"}</dd>
            {f.stripe_customer_id && <><dt>Stripe</dt><dd className="small">{d.links.customer ? <a href={d.links.customer} target="_blank" rel="noopener">customer</a> : f.stripe_customer_id}
              {f.stripe_subscription_id ? <> · {d.links.subscription ? <a href={d.links.subscription} target="_blank" rel="noopener">subscription</a> : f.stripe_subscription_id}</> : null}</dd></>}
          </dl>
          <div className="btns" style={{ marginTop: 14 }}>
            {f.stripe_subscription_id && <button className="btn" onClick={() => run("refresh", {}, "Re-checked with Stripe.")}>Re-check with Stripe</button>}
            {f.comped
              ? <button className="btn" onClick={() => setAct({ path: "uncomp", title: "Remove free use", button: "Remove", text: "The brokerage goes back to its Stripe status. If it has no subscription, its owner will be asked to add a card." })}>Remove comp</button>
              : <button className="btn" onClick={() => setAct({ path: "comp", title: "Let this brokerage use Doorstep for free", button: "Comp", text: "It keeps full access whatever its Stripe status. Any existing Stripe subscription is not cancelled: do that in Stripe if needed." })}>Comp (free use)</button>}
          </div>
        </section>

        <section className="panel">
          <h2>Usage</h2>
          <dl className="kv">
            <dt>Deals</dt><dd>{d.deals.active} active · {d.deals.closed} closed · {d.deals.total} total</dd>
            <dt>Clients and helpers</dt><dd>{d.clients}</dd>
            <dt>DocuSign</dt><dd>{d.docusign ? <>{d.docusign.account_name}{d.docusign.last_error ? <span className="badge warn"> error</span> : null}</> : "not connected"}</dd>
          </dl>
          <div className="btns" style={{ marginTop: 14 }}>
            {f.status === "suspended"
              ? <button className="btn p" onClick={() => setAct({ path: "unsuspend", title: "Unsuspend this brokerage", button: "Unsuspend", text: "Its brokers can sign in again." })}>Unsuspend</button>
              : <button className="btn" style={{ color: "var(--warn)" }} onClick={() => setAct({ path: "suspend", title: "Suspend this brokerage", button: "Suspend", danger: true, text: "All of its brokers are signed out now and can’t sign in. Clients can still open their pages. Billing is not changed: cancel the subscription in Stripe if you also want to stop charging." })}>Suspend</button>}
          </div>
        </section>
      </div>

      <section className="panel" style={{ marginTop: 14, padding: 0, overflowX: "auto" }}>
        <h2 style={{ padding: "16px 16px 0" }}>Brokers</h2>
        <table className="tbl">
          <thead><tr><th>Name</th><th>Role</th><th>Two-step</th><th>Active deals</th><th>Last active</th></tr></thead>
          <tbody>{d.members.map((m) => (
            <tr key={m.id} style={m.disabled_at ? { opacity: 0.55 } : undefined}>
              <td>{m.name}<div className="small muted">{m.email}</div></td>
              <td>{m.firm_role}{m.disabled_at ? " (deactivated)" : ""}</td>
              <td>{m.totp_enabled ? "On" : "Off"}</td>
              <td>{m.active_deals}</td>
              <td className="nowrap">{m.last_active_at ? fmtT(m.last_active_at) : "—"}</td>
            </tr>))}</tbody>
        </table>
      </section>

      <div className="two" style={{ alignItems: "start", marginTop: 14 }}>
        <section className="panel">
          <h2>Staff actions</h2>
          {d.log.length === 0 ? <p className="muted">None yet.</p> : <ul className="log">{d.log.map((l) => (
            <li key={l.id}><time>{fmtT(l.created_at)}</time><span><b>{ACTION_LABEL[l.action] ?? l.action}</b> by {l.staff_name ?? "staff"}{l.detail?.reason ? `: ${String(l.detail.reason)}` : ""}</span></li>))}</ul>}
        </section>
        <section className="panel">
          <h2>Stripe events</h2>
          {d.events.length === 0 ? <p className="muted">None received.</p> : <ul className="log">{d.events.map((e) => (
            <li key={e.id}><time>{fmtT(e.received_at)}</time><span>{e.type}</span></li>))}</ul>}
        </section>
      </div>

      {act && (
        <Dialog title={act.title} onClose={() => setAct(null)}>
          <p>{act.text}</p>
          <div className="fld"><label htmlFor="r">Reason (saved in the staff log)</label><input id="r" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          <div className="btns"><button className="btn p" style={act.danger ? { background: "var(--warn)" } : undefined} disabled={!reason.trim()} onClick={() => run(act.path, { reason }, `${act.button}: done.`)}>{act.button}</button>
            <button className="btn" onClick={() => setAct(null)}>Cancel</button></div>
        </Dialog>
      )}
    </main>
  );
}
