"use client";
import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { api, fmtD } from "@/lib/client";
import { useBilling, daysLeft } from "@/components/Billing";

const STATUS: Record<string, [string, string]> = {
  free: ["ok", "Free"], comped: ["ok", "Free (arranged with Doorstep)"], setup: ["wait", "Card needed"], trial: ["ok", "Free trial"],
  active: ["ok", "Active"], grace: ["wait", "Payment problem"], read_only: ["warn", "Read-only"], suspended: ["warn", "Suspended"],
};

function BillingInner() {
  const sp = useSearchParams();
  const b = useBilling();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(sp.get("checkout") === "error" ? sp.get("message") ?? "Something went wrong with checkout." : "");
  if (!b) return null;
  const go = async (path: string) => {
    setBusy(true); setError("");
    try { const { url } = await api<{ url: string }>(path, { method: "POST" }); window.location.href = url; }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const [cls, label] = STATUS[b.state] ?? ["", b.state];
  const seats = b.billedSeats ?? b.activeSeats;

  return (
    <main className="cwrap" style={{ maxWidth: 680 }}>
      <h1 style={{ fontSize: 30, marginBottom: 14 }}>Billing</h1>
      {sp.get("checkout") === "done" && <div className="okmsg">You’re all set. {b.state === "trial" ? `Your free trial runs until ${b.trialEndsAt ? fmtD(b.trialEndsAt) : "the end of the trial"}.` : "Thanks!"}</div>}
      {sp.get("checkout") === "pending" && <div className="lock">Stripe is still confirming your card. Refresh this page in a minute.</div>}
      {sp.get("checkout") === "cancelled" && <div className="lock">Checkout was cancelled. Nothing was charged.</div>}
      {error && <div className="err">{error}</div>}
      {b.simulated && <div className="lock">Test playground: billing is simulated. No real card is charged.</div>}

      {!b.enabled ? <section className="panel"><p>Billing isn’t turned on on this server, so your brokerage uses Doorstep for free.</p></section> : <>
        {b.state === "setup" && (
          <section className="panel">
            <h2>Start your {b.trialDays}-day free trial</h2>
            <p>Doorstep is priced per agent, per month. Add a card to start: you won’t be charged until the trial ends, and you can cancel any time before then.</p>
            <p className="muted">Your brokerage has {b.activeSeats} active agent{b.activeSeats === 1 ? "" : "s"} (you included). Adding or removing agents later updates your bill automatically.</p>
            {b.canManage
              ? <button className="btn p" disabled={busy} onClick={() => go("billing/checkout")}>{b.hasSubscription ? "Restart subscription" : "Add a card and start the free trial"}</button>
              : <div className="lock">Your brokerage’s owner needs to add a card before you can start using Doorstep.</div>}
          </section>
        )}

        {b.state !== "setup" && (
          <section className="panel">
            <div className="spread"><h2 style={{ margin: 0 }}>Your plan</h2><span className={`badge ${cls}`}>{label}</span></div>
            <dl className="kv" style={{ marginTop: 12 }}>
              <dt>Agent seats</dt><dd>{seats}{b.billedSeats !== null && b.billedSeats !== b.activeSeats ? <span className="muted"> (updating to {b.activeSeats})</span> : null}</dd>
              {b.state === "trial" && b.trialEndsAt && <><dt>Free trial ends</dt><dd>{fmtD(b.trialEndsAt)} ({daysLeft(b.trialEndsAt)} days left)</dd></>}
              {b.currentPeriodEnd && b.state !== "trial" && ["active", "grace"].includes(b.state) && <><dt>{b.cancelAtPeriodEnd ? "Ends on" : "Renews on"}</dt><dd>{fmtD(b.currentPeriodEnd)}</dd></>}
              {b.cancelAtPeriodEnd && b.state === "trial" && <><dt>After the trial</dt><dd>Cancelled: you won’t be charged</dd></>}
            </dl>
            {b.state === "grace" && <div className="lock" style={{ marginTop: 14, background: "var(--waitbg)", color: "var(--wait)" }}>
              Your last payment didn’t go through. Update your card by <b>{b.graceEndsAt ? fmtD(b.graceEndsAt) : "soon"}</b>, or Doorstep becomes read-only for your brokerage. Your clients aren’t affected.</div>}
            {b.state === "read_only" && <div className="lock" style={{ marginTop: 14 }}>
              Doorstep is <b>read-only</b> for your brokerage: everyone can still view and download, but nothing can be changed or sent. Your clients can still use their pages. {b.billingStatus === "canceled" ? "Restart your subscription" : "Update your card"} to unlock everything right away.</div>}
            {b.state === "comped" && <p className="muted" style={{ marginTop: 12 }}>Doorstep has arranged for your brokerage to use it for free. Nothing to do here.</p>}
            {b.canManage && b.state !== "comped" && (
              <div className="row" style={{ marginTop: 14 }}>
                {b.billingStatus === "canceled" || b.billingStatus === "incomplete_expired"
                  ? <button className="btn p" disabled={busy} onClick={() => go("billing/checkout")}>Restart subscription</button>
                  : <button className="btn p" disabled={busy} onClick={() => go("billing/portal")}>Manage billing</button>}
                {b.hasSubscription && b.billingStatus === "canceled" && <button className="btn" disabled={busy} onClick={() => go("billing/portal")}>Invoices</button>}
              </div>
            )}
            {b.canManage && b.state !== "comped" && <p className="small muted" style={{ marginTop: 10 }}>Manage billing opens Stripe, where you can update your card, download invoices or cancel.</p>}
            {!b.canManage && <p className="small muted" style={{ marginTop: 10 }}>Only your brokerage’s owner or an admin can change billing.</p>}
          </section>
        )}
      </>}
    </main>
  );
}

export default function BillingPage() { return <Suspense><BillingInner /></Suspense>; }
