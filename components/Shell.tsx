"use client";
import { useEffect, useState } from "react";
import { Brand } from "./ui";

export function CenterBox({ title, sub, children }: { title: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <main className="wrapc">
      <div style={{ marginBottom: 18 }}><Brand /></div>
      <div className="boxc">
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
        <div style={{ marginTop: 14 }}>{children}</div>
      </div>
    </main>
  );
}

interface Playground { enabled: boolean; brokerEmail?: string | null; agentEmail?: string | null; staffEmail?: string | null; password?: string; signupCode?: string | null; billingSimulated?: boolean }
let cache: Promise<Playground> | null = null;
export function usePlayground() {
  const [p, setP] = useState<Playground | null>(null);
  useEffect(() => {
    cache ??= fetch("/api/playground").then((r) => r.json()).catch(() => ({ enabled: false }));
    cache.then(setP);
  }, []);
  return p;
}

/** Yellow strip shown only in the test playground. */
export function PlaygroundBar() {
  const p = usePlayground();
  if (!p?.enabled) return null;
  return <div className="playbar">Test playground: no real emails are sent. <a href="/dev/mailbox" target="_blank" rel="noopener">Open the mailbox</a> to see sign-in links and codes.</div>;
}
