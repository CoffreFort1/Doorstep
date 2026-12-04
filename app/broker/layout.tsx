"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Brand } from "@/components/ui";
import { PlaygroundBar } from "@/components/Shell";
import { BillingBanner, useBilling } from "@/components/Billing";

export default function BrokerLayout({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<{ firm: string; firmRole: string } | null>(null);
  useEffect(() => { api("me").then(setMe).catch(() => {}); }, []);
  const billing = useBilling();
  return (
    <>
      <PlaygroundBar />
      <header className="top">
        <a href="/broker" style={{ color: "inherit", textDecoration: "none" }}><Brand /></a>
        {me?.firm && <span className="muted" style={{ fontSize: 15 }}>{me.firm}</span>}
        <div className="row" style={{ marginLeft: "auto" }}>
          {billing?.enabled && billing.canManage && <a className="btn" href="/broker/billing">Billing</a>}
          <a className="btn" href="/broker/team">{me && me.firmRole !== "agent" ? "Team and settings" : "Team"}</a>
          <a className="btn" href="/broker/account">Account</a>
          <button className="btn" onClick={async () => { await api("auth/logout", { method: "POST" }); window.location.href = "/login"; }}>Sign out</button>
        </div>
      </header>
      <BillingBanner />
      {children}
    </>
  );
}
