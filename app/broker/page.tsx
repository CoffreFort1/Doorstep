"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Ring, Dialog } from "@/components/ui";
import { stuck, type DealCard } from "@/lib/stuck";

type View = "active" | "attention" | "archived";

export default function BrokerHome() {
  const [deals, setDeals] = useState<DealCard[] | null>(null);
  const [view, setView] = useState<View>("active");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  useEffect(() => { api<DealCard[]>("deals").then(setDeals); }, []);
  if (!deals) return null;

  const active = deals.filter((d) => d.status === "active");
  const attention = active.filter((d) => stuck(d).length);
  const archived = deals.filter((d) => d.status !== "active");
  let list = view === "archived" ? archived : view === "attention" ? attention : active;
  const term = q.trim().toLowerCase();
  if (term) list = deals.filter((d) => [d.address, d.city, d.client_name, d.kind].some((x) => x?.toLowerCase().includes(term)));
  const calls = active.flatMap((d) => stuck(d).map((s) => ({ d, s })));
  const nav: [View, string, number][] = [["active", "Active deals", active.length], ["attention", "Needs attention", attention.length], ["archived", "Closed and archived", archived.length]];

  return (
    <div className="shell">
      <nav className="side" aria-label="Deals">
        <button className="new" onClick={() => setCreating(true)}>
          <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M11 4v14M4 11h14" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg>New deal
        </button>
        {nav.map(([k, l, n]) => <button key={k} className="nav" aria-current={view === k && !term} onClick={() => { setView(k); setQ(""); }}>{l}<span className="n">{n}</span></button>)}
      </nav>
      <main className="main">
        <form className="bsearch" onSubmit={(e) => e.preventDefault()}>
          <input placeholder="Search deals, clients, addresses" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search deals" />
        </form>
        {!term && view === "active" && calls.length > 0 && <>
          <div className="sec">Who to call today</div>
          <div className="panel" style={{ marginBottom: 6 }}>
            <ul className="log">{calls.map(({ d, s }, i) => (
              <li key={i}><time>{d.client_name?.split(" ")[0] ?? "—"}</time><span>{s} · <a href={`/broker/deals/${d.id}`}>{d.address}</a></span></li>
            ))}</ul>
          </div>
        </>}
        <div className="sec">{term ? `Results for “${q}”` : nav.find((n) => n[0] === view)![1]}</div>
        {list.length === 0 ? <div className="empty">{deals.length === 0 ? "No deals yet. Start one with New deal." : view === "attention" ? "Nobody is stuck right now." : "Nothing here."}</div> : (
          <div className="grid">
            {list.map((d) => {
              const s = stuck(d);
              return (
                <a key={d.id} className="card" href={`/broker/deals/${d.id}`} style={{ color: "inherit", textDecoration: "none" }}>
                  <Ring done={d.done} total={d.total} size={64} />
                  <div>
                    <h3>{d.address}</h3>
                    <p>{d.client_name ?? "No client yet"} · {d.kind}</p>
                    {d.status !== "active" ? <p>{d.status === "closed" ? "Closed" : "Archived"}</p> : d.next_step ? <p>Next: {d.next_step}</p> : null}
                    {s[0] && <span className="alert">{s[0]}</span>}
                  </div>
                </a>
              );
            })}
          </div>
        )}
      </main>
      {creating && <NewDeal onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewDeal({ onClose }: { onClose: () => void }) {
  const [templates, setTemplates] = useState<{ id: string; label: string; steps: number }[]>([]);
  const [f, setF] = useState({ address: "", city: "", state: "", template: "listing" });
  const [error, setError] = useState("");
  useEffect(() => { api("templates").then(setTemplates); }, []);
  return (
    <Dialog title="New deal" onClose={onClose}>
      {error && <div className="err">{error}</div>}
      <form onSubmit={async (e) => {
        e.preventDefault(); setError("");
        try { const r = await api<{ id: string }>("deals", { body: f }); window.location.href = `/broker/deals/${r.id}`; }
        catch (err) { setError((err as Error).message); }
      }}>
        <div className="fld"><label htmlFor="ad">Property address</label><input id="ad" required autoFocus value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></div>
        <div className="two">
          <div className="fld"><label htmlFor="ci">City or county</label><input id="ci" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></div>
          <div className="fld"><label htmlFor="st">State</label><input id="st" maxLength={2} placeholder="CO" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} /></div>
        </div>
        <div className="fld"><label htmlFor="tp">Checklist</label>
          <select id="tp" value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })}>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.label}{t.steps ? ` (${t.steps} steps)` : ""}</option>)}
          </select></div>
        <div className="btns"><button className="btn p">Create deal</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  );
}
