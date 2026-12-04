"use client";
import { useEffect, useState } from "react";
import { api, fmtD } from "@/lib/client";

export interface BillingSummary {
  enabled: boolean; simulated: boolean; canManage: boolean;
  state: "free" | "comped" | "setup" | "trial" | "active" | "grace" | "read_only" | "suspended";
  canWrite: boolean; graceEndsAt: string | null; billingStatus: string;
  trialEndsAt: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean;
  billedSeats: number | null; activeSeats: number; trialDays: number; graceDays: number; hasSubscription: boolean;
}

export function useBilling() {
  const [b, setB] = useState<BillingSummary | null>(null);
  useEffect(() => { api<BillingSummary>("billing").then(setB).catch(() => {}); }, []);
  return b;
}

export const daysLeft = (t: string | null) => (t ? Math.max(0, Math.ceil((new Date(t).getTime() - Date.now()) / 86400000)) : 0);

/** Strip under the header: trial ending, payment problem, read-only. Also sends a brokerage without a card to the billing page. */
export function BillingBanner() {
  const b = useBilling();
  const onBilling = typeof window !== "undefined" && window.location.pathname.startsWith("/broker/billing");
  useEffect(() => {
    if (b?.enabled && b.state === "setup" && !onBilling) window.location.href = "/broker/billing";
  }, [b, onBilling]);
  if (!b?.enabled || onBilling) return null;
  const fix = b.canManage ? <a href="/broker/billing">{b.state === "read_only" ? "Fix billing" : "Billing"}</a> : <span>Ask your brokerage’s owner to fix billing.</span>;
  if (b.state === "read_only") return <div className="bill warn" role="alert"><b>Doorstep is read-only for your brokerage.</b> You can view and download everything, but not make changes. {fix}</div>;
  if (b.state === "grace") return <div className="bill wait" role="alert"><b>There’s a problem with your brokerage’s payment.</b> Fix it by {b.graceEndsAt ? fmtD(b.graceEndsAt) : "soon"} or Doorstep becomes read-only. {fix}</div>;
  if (b.state === "trial" && b.canManage && daysLeft(b.trialEndsAt) <= 7) {
    const n = daysLeft(b.trialEndsAt);
    return <div className="bill">Free trial: {n === 0 ? "ends today" : `${n} day${n === 1 ? "" : "s"} left`}. Your card is charged after that unless you cancel. <a href="/broker/billing">Billing</a></div>;
  }
  if (b.cancelAtPeriodEnd && b.canManage && b.currentPeriodEnd) return <div className="bill">Your subscription ends on {fmtD(b.currentPeriodEnd)}. <a href="/broker/billing">Keep it</a></div>;
  return null;
}
