"use client";
import { usePathname } from "next/navigation";
import { api } from "@/lib/client";
import { Brand } from "@/components/ui";
import { PlaygroundBar } from "@/components/Shell";

export default function StaffLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname() ?? "";
  const bare = path.startsWith("/staff/login") || path.startsWith("/staff/setup");
  return (
    <>
      <PlaygroundBar />
      {!bare && (
        <header className="top">
          <a href="/staff" style={{ color: "inherit", textDecoration: "none" }}><Brand name="Doorstep staff" /></a>
          <div className="row" style={{ marginLeft: "auto" }}>
            <a className="btn" href="/staff">Brokerages</a>
            <a className="btn" href="/staff/audit">Staff log</a>
            <a className="btn" href="/staff/account">Account</a>
            <button className="btn" onClick={async () => { await api("staff/logout", { method: "POST" }); window.location.href = "/staff/login"; }}>Sign out</button>
          </div>
        </header>
      )}
      {children}
    </>
  );
}
