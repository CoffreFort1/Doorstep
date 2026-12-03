"use client";
import { api } from "@/lib/client";
import { Brand } from "@/components/ui";
import { PlaygroundBar } from "@/components/Shell";

export default function BrokerLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PlaygroundBar />
      <header className="top">
        <a href="/broker" style={{ color: "inherit", textDecoration: "none" }}><Brand /></a>
        <div className="row" style={{ marginLeft: "auto" }}>
          <a className="btn" href="/broker/account">Account</a>
          <button className="btn" onClick={async () => { await api("auth/logout", { method: "POST" }); window.location.href = "/login"; }}>Sign out</button>
        </div>
      </header>
      {children}
    </>
  );
}
