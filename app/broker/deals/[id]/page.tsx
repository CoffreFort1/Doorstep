"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { api, openDoc, fmtT, fmtD, statusOf, textBadge, BROKER_SECTION_LABEL, first } from "@/lib/client";
import { Ring, DocIcon, Dialog, DocDialog, Thread, useToast } from "@/components/ui";
import { stuck } from "@/lib/stuck";

interface Person { id: string; role: "client" | "helper"; relation: string | null; can_act: boolean; last_seen_at: string | null; user_id: string; name: string; email: string; phone: string | null }
interface Item { id: string; label: string; kind: string; who: string; doc_id: string | null; sign_url: string | null; done: boolean; done_at: string | null }
interface Doc {
  id: string; name: string; section: string; note: string | null; mime_type: string; size_bytes: number; version: number; replaced_by: string | null;
  scan_status: string; text_status: string; text_error: string | null; created_at: string; uploaded_by_name: string | null; from_client: boolean;
  viewed_by: { name: string; at: string }[];
}
interface Comment { id: string; document_id: string; page: number | null; text: string; created_at: string; resolved_at: string | null; author_name: string | null; document_name: string }
interface SigReq {
  id: string; document_id: string; status: string; created_at: string; sent_at: string | null; completed_at: string | null; last_error: string | null; document_name: string;
  signers: { dealPersonId: string; name: string; status: string; order: number }[];
}
const SIG_LABEL: Record<string, [string, string]> = {
  draft: ["wait", "Draft: place fields and send"], sent: ["wait", "Out for signature"], delivered: ["wait", "Out for signature"],
  completed: ["ok", "Signed by everyone"], declined: ["warn", "Declined"], voided: ["", "Cancelled"], failed: ["warn", "Couldn’t be created"],
};
interface Data {
  deal: { id: string; address: string; city: string | null; state: string | null; kind: string; status: string; broker_id: string };
  agent: { id: string; name: string } | null; agents: { id: string; name: string; firm_role: string }[];
  people: Person[]; items: Item[]; documents: Doc[]; messages: any[]; comments: Comment[];
  searches: { q: string; hit: boolean; created_at: string; name: string }[];
  activity: { action: string; detail: any; created_at: string; name: string | null; role: string | null }[];
}

const SECTIONS = ["review", "records", "signed", "from_client", "private"];
const ACCEPT = "application/pdf,.pdf,.docx,.xlsx,.csv,.txt,image/*,.heic";

function describe(a: Data["activity"][number]) {
  const who = a.name ?? "Someone", d = a.detail ?? {};
  const map: Record<string, string> = {
    "deal.create": "created the deal room", "door.open": "opened their page", "doc.upload": `uploaded ${d.name}`,
    "doc.view": `viewed ${d.name}`, "doc.download": `downloaded ${d.name}`, "doc.update": `updated ${d.name}`, "doc.delete": `removed ${d.name}`,
    "item.done": `finished “${d.label}”`, "item.undone": `reopened “${d.label}”`, "item.add": `added step “${d.label}”`, "item.delete": `removed step “${d.label}”`,
    "item.update": `changed step “${d.label}”`, "comment.add": `asked a question on ${d.document}`, "comment.resolve": "marked a question answered",
    "person.add_client": `added ${d.name} as the client`, "person.add_helper": `invited ${d.name}${d.relation ? ` (${d.relation})` : ""}`,
    "person.remove": `removed ${d.name}`, "person.resend_link": `sent ${d.name} a new link`, "person.copy_link": `copied ${d.name}'s link`,
    "person.permissions": `changed what ${d.name} can do`, "ask": `searched “${d.q}”${d.found ? "" : " (nothing found)"}`,
    "deal.closed": "closed the deal", "deal.archived": "archived the deal", "deal.active": "reopened the deal", "activity.export": "exported the activity log",
    "deal.reassign": "reassigned the deal to another agent", "sign.draft": `started a signature request for ${d.document}`, "sign.sent": `sent ${d.document} for signature`,
    "sign.completed": `${d.document} was signed by everyone`, "sign.declined": `${d.document} was declined`, "sign.voided": `${d.document}'s signature request was cancelled`,
    "sign.view": `opened the signing page for ${d.document}`,
  };
  return `${who} ${map[a.action] ?? a.action}`;
}

export default function BrokerDeal() {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<Data | null>(null);
  const [meId, setMeId] = useState("");
  const [error, setError] = useState("");
  const [toast, toastNode] = useToast();
  const [openDocId, setOpenDocId] = useState<string | null>(null);
  const [adding, setAdding] = useState<"client" | "helper" | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const target = useRef<{ section: string; replaces?: string }>({ section: "review" });

  const [myRole, setMyRole] = useState("agent");
  const [sigs, setSigs] = useState<SigReq[]>([]);
  const [dsConnected, setDsConnected] = useState(false);
  const [signDoc, setSignDoc] = useState<Doc | null>(null);
  const sp = useSearchParams();
  const load = useCallback(async () => {
    await api<Data>(`deals/${id}`).then(setD, (e) => setError(e.message));
    api<SigReq[]>(`deals/${id}/signatures`).then(setSigs).catch(() => {});
  }, [id]);
  useEffect(() => {
    load();
    api<{ id: string; firmRole: string }>("me").then((m) => { setMeId(m.id); setMyRole(m.firmRole); });
    api<{ connected: boolean }>("docusign").then((x) => setDsConnected(x.connected)).catch(() => {});
  }, [load]);
  useEffect(() => {
    const st = sp.get("signing");
    if (st === "sent") toast("Sent. Your client can now sign from their Doorstep page.");
    else if (st === "saved") toast("Saved as a draft. Finish placing fields and press Send when you’re ready.");
    else if (st) toast(`DocuSign status: ${st}`);
  }, [sp, toast]);
  if (error) return <main className="main"><div className="empty">{error} <a href="/broker">Back to deals</a></div></main>;
  if (!d) return null;

  const err = (m: string) => toast(m);
  const call = async (fn: () => Promise<unknown>, ok?: string) => { try { await fn(); if (ok) toast(ok); await load(); } catch (e) { toast((e as Error).message); } };
  const client = d.people.find((p) => p.role === "client");
  const helpers = d.people.filter((p) => p.role === "helper");
  const live = d.documents.filter((x) => !x.replaced_by);
  const done = d.items.filter((i) => i.done).length;
  const card = { ...d.deal, created_at: "", client_name: client?.name ?? null, client_last_seen: client?.last_seen_at ?? null, total: d.items.length, done,
    next_step: d.items.find((i) => !i.done && i.who === "client")?.label ?? null, unread: 0, open_comments: d.comments.filter((c) => !c.resolved_at).length, new_uploads: 0 };
  const reasons = stuck(card).filter((r) => !/waiting for a reply|new document/.test(r));
  const locked = d.deal.status !== "active";

  async function upload(files: FileList | File[], section: string, replaces?: string) {
    for (const f of Array.from(files)) {
      const form = new FormData();
      form.append("file", f); form.append("section", section);
      if (replaces) form.append("replaces", replaces);
      try { await api(`deals/${id}/docs`, { form }); } catch (e) { toast(`${f.name}: ${(e as Error).message}`); }
    }
    toast(section === "private" ? "Uploaded. Only you can see it." : "Uploaded. It appears for your client once the virus check finishes.");
    load();
  }
  function pick(section: string, replaces?: string) { target.current = { section, replaces }; fileIn.current?.click(); }
  async function copyLink(p: Person) {
    try {
      const r = await api<{ link: string }>(`people/${p.id}/link`, { method: "POST" });
      await navigator.clipboard?.writeText(r.link).catch(() => {});
      window.prompt(`${p.name}'s link (copied). Send it by text or email. When they open it, we'll email them a code.`, r.link);
    } catch (e) { toast((e as Error).message); }
  }

  return (
    <main className="main">
      <div className="crumb"><a href="/broker">Deals</a>›<span>{d.deal.address}</span></div>
      <div className="dhead">
        <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
          <Ring done={done} total={d.items.length} size={72} />
          <div>
            <h1>{d.deal.address}</h1>
            <div className="who">{[d.deal.city, d.deal.state].filter(Boolean).join(", ")} · {d.deal.kind}{client ? ` · ${client.name}${client.phone ? `, ${client.phone}` : ""}` : ""}</div>
            <div className="who small">Agent: {myRole !== "agent" && !locked ? (
              <select aria-label="Agent" value={d.deal.broker_id} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "2px 6px", background: "var(--bg)" }}
                onChange={(e) => call(() => api(`deals/${id}`, { method: "PATCH", body: { brokerId: e.target.value } }), "Deal reassigned")}>
                {d.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>) : d.agent?.name}</div>
          </div>
        </div>
        <div className="btns">
          {!locked && <button className="btn" onClick={() => pick("review")}>Upload</button>}
          {client && <button className="btn" onClick={() => copyLink(client)}>Copy client link</button>}
          <a className="btn" href={`/broker/deals/${id}/preview`} target="_blank" rel="noopener">See client view</a>
          <a className="btn" href={`/api/deals/${id}/activity.csv`}>Export activity</a>
          {locked
            ? <button className="btn p" onClick={() => call(() => api(`deals/${id}`, { method: "PATCH", body: { status: "active" } }), "Deal reopened")}>Reopen</button>
            : <button className="btn p" onClick={() => confirm("Close this deal? Clients keep read-only access.") && call(() => api(`deals/${id}`, { method: "PATCH", body: { status: "closed" } }), "Deal closed")}>Close deal</button>}
        </div>
      </div>
      {locked && <div className="lock"><b>Closed.</b> Your client can still read and download everything, but nothing can be uploaded or changed.</div>}
      {reasons.length > 0 && <div className="lock" style={{ background: "var(--waitbg)", color: "var(--wait)" }}><b>Needs attention:</b> {reasons.join(" · ")}</div>}

      <div className="cols">
        <div>
          <div className="panel">
            <h2>Documents</h2>
            {SECTIONS.map((s) => {
              const docs = live.filter((x) => x.section === s);
              if (s === "from_client" && !docs.length) return null;
              return (
                <div key={s}>
                  <div className="sec">{BROKER_SECTION_LABEL[s]}</div>
                  <div className={`drop ${over === s ? "over" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(s); }} onDragLeave={() => setOver(null)}
                    onDrop={(e) => { e.preventDefault(); setOver(null); if (!locked) upload(e.dataTransfer.files, s === "from_client" ? "records" : s); }}>
                    <div className="files">
                      {docs.map((x) => <FileCard key={x.id} doc={x} locked={locked} versions={d.documents.filter((v) => v.replaced_by && v.name === x.name).length}
                        canSign={dsConnected && !locked && x.section !== "private" && x.scan_status === "clean" && /pdf|wordprocessingml|spreadsheetml/.test(x.mime_type) && !!client}
                        onSign={() => setSignDoc(x)}
                        onOpen={() => setOpenDocId(x.id)} onReplace={() => pick(x.section, x.id)} onChanged={load} onError={err} />)}
                      {!docs.length && <button className="empty" style={{ padding: 14, textAlign: "left", background: "none" }} disabled={locked} onClick={() => pick(s)}>
                        {locked ? "Nothing here." : s === "private" ? "Drag files here that only you should see" : "Drag files here, or click to choose"}</button>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {(sigs.length > 0 || dsConnected) && (
            <div className="panel">
              <h2>Signatures (DocuSign)</h2>
              {sigs.length === 0 && <p className="muted small">Use “Send for signature” on a document. Your client signs right on their Doorstep page.</p>}
              {sigs.map((r) => {
                const [cls, label] = SIG_LABEL[r.status] ?? ["", r.status];
                return (
                  <div key={r.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                    <div className="spread"><b>{r.document_name}</b><span className={`badge ${cls}`}>{label}</span></div>
                    <div className="small muted">{r.signers.map((x) => `${x.name}: ${x.status === "signed" ? "signed" : x.status === "declined" ? "declined" : "waiting"}`).join(" · ")} · started {fmtT(r.created_at)}</div>
                    {!locked && <div className="row" style={{ marginTop: 6 }}>
                      {r.status === "draft" && <button className="mini" onClick={async () => { try { const x = await api<{ url: string }>(`signatures/${r.id}/sender`, { method: "POST" }); window.location.href = x.url; } catch (e) { toast((e as Error).message); } }}>Place fields and send</button>}
                      {["sent", "delivered"].includes(r.status) && <button className="mini" onClick={() => call(() => api(`signatures/${r.id}/refresh`, { method: "POST" }), "Status checked")}>Check status</button>}
                      {["draft", "sent", "delivered"].includes(r.status) && <button className="mini" onClick={() => confirm("Cancel this signature request? Anyone who hasn’t signed can no longer sign.") && call(() => api(`signatures/${r.id}/cancel`, { method: "POST" }), "Cancelled")}>Cancel</button>}
                    </div>}
                  </div>
                );
              })}
            </div>
          )}

          <div className="panel">
            <h2>Checklist</h2>
            <ul className="chk">
              {d.items.map((i) => <ItemRow key={i.id} item={i} docs={live.filter((x) => x.section !== "private")} locked={locked} onChanged={load} onError={err} />)}
            </ul>
            {!locked && <AddItem dealId={id} onAdded={load} onError={err} />}
          </div>
        </div>

        <div>
          <div className="panel">
            <h2>People</h2>
            {!client && <p className="muted">No client yet. Add them and they’ll get their own link by email.</p>}
            {d.people.map((p) => (
              <div key={p.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                <div className="spread"><b>{p.name}</b><span className="badge">{p.role === "client" ? "Client" : p.relation || "Helper"}{p.role === "helper" && !p.can_act ? " · view only" : ""}</span></div>
                <div className="small muted">{p.email}{p.phone ? ` · ${p.phone}` : ""} · {p.last_seen_at ? `last opened ${fmtT(p.last_seen_at)}` : "hasn’t opened yet"}</div>
                <div className="row" style={{ marginTop: 6 }}>
                  <button className="mini" onClick={() => copyLink(p)}>Copy link</button>
                  <button className="mini" onClick={() => confirm(`Email ${first(p.name)} a new link? Their old link will stop working.`) && call(() => api(`people/${p.id}/resend`, { method: "POST" }), "New link sent")}>Email new link</button>
                  {p.role === "helper" && <button className="mini" onClick={() => call(() => api(`people/${p.id}`, { method: "PATCH", body: { canAct: !p.can_act } }), p.can_act ? "Now view only" : "Can now make changes")}>{p.can_act ? "Make view only" : "Allow changes"}</button>}
                  <button className="mini" onClick={() => confirm(`Remove ${p.name}? Their access ends immediately.`) && call(() => api(`people/${p.id}`, { method: "DELETE" }), "Removed")}>Remove</button>
                </div>
              </div>
            ))}
            {!locked && <div className="btns" style={{ marginTop: 10 }}>
              {!client && <button className="btn p" onClick={() => setAdding("client")}>Add client</button>}
              <button className="btn" onClick={() => setAdding("helper")}>Add family or attorney</button>
            </div>}
          </div>

          <div className="panel">
            <h2>Messages{client ? ` with ${first(client.name)}` : ""}{helpers.length ? " and helpers" : ""}</h2>
            {meId && <Thread dealId={id} meId={meId} canSend={!locked} placeholder="Write a message" initial={d.messages} onError={err} />}
          </div>

          {d.comments.length > 0 && (
            <div className="panel">
              <h2>Questions on documents</h2>
              {d.comments.map((c) => (
                <div key={c.id} className={`cmt ${c.resolved_at ? "res" : ""}`}>
                  <b>{c.author_name}</b> on <button className="linkbtn" onClick={() => setOpenDocId(c.document_id)}>{c.document_name}</button>{c.page ? `, page ${c.page}` : ""} · <span className="muted">{fmtT(c.created_at)}</span>
                  <div>{c.text}</div>
                  <button className="mini" style={{ marginTop: 6 }} onClick={() => call(() => api(`comments/${c.id}/resolve`, { body: { resolved: !c.resolved_at } }))}>{c.resolved_at ? "Reopen" : "Mark answered"}</button>
                </div>
              ))}
            </div>
          )}

          {d.searches.length > 0 && (
            <div className="panel">
              <h2>What they asked</h2>
              <p className="small muted" style={{ marginTop: -6 }}>Questions typed into “Ask about your deal”. Red ones found nothing: maybe a document is missing.</p>
              <div>{d.searches.map((s, i) => <span key={i} className="pill" style={s.hit ? undefined : { color: "var(--warn)" }} title={`${s.name}, ${fmtT(s.created_at)}`}>{s.q}</span>)}</div>
            </div>
          )}

          <div className="panel">
            <h2>Activity</h2>
            <ul className="log">{d.activity.filter((a) => a.action !== "door.open" || a.role === "person").slice(0, 60).map((a, i) => (
              <li key={i}><time>{fmtT(a.created_at)}</time><span>{describe(a)}</span></li>
            ))}</ul>
          </div>
        </div>
      </div>

      <input ref={fileIn} type="file" accept={ACCEPT} multiple hidden
        onChange={(e) => { if (e.target.files?.length) upload(e.target.files, target.current.section, target.current.replaces); e.target.value = ""; }} />
      {openDocId && (() => { const doc = d.documents.find((x) => x.id === openDocId); return doc ? <DocDialog doc={doc} onError={err} onClose={() => { setOpenDocId(null); load(); }} /> : null; })()}
      {adding && <AddPerson dealId={id} role={adding} onClose={() => setAdding(null)} onDone={(m) => { setAdding(null); toast(m); load(); }} />}
      {signDoc && <SendForSignature doc={signDoc} people={d.people} items={d.items} onClose={() => setSignDoc(null)} onError={err} />}
      {toastNode}
    </main>
  );
}

function FileCard({ doc, locked, versions, canSign, onSign, onOpen, onReplace, onChanged, onError }: {
  doc: Doc; locked: boolean; versions: number; canSign: boolean; onSign: () => void; onOpen: () => void; onReplace: () => void; onChanged: () => void; onError: (m: string) => void;
}) {
  const [note, setNote] = useState(doc.note ?? "");
  const [cls, label] = textBadge(doc);
  const save = (body: object) => api(`docs/${doc.id}`, { method: "PATCH", body }).then(onChanged, (e) => onError(e.message));
  return (
    <div className="file">
      <div className="fn"><DocIcon section={doc.section} /><button className="linkbtn" style={{ textAlign: "left", fontWeight: 700, color: "inherit", textDecoration: "none" }} onClick={onOpen}>{doc.name}</button></div>
      <div className="meta">
        {doc.from_client ? `From ${doc.uploaded_by_name}` : "You"} · {fmtD(doc.created_at)}{doc.version > 1 ? ` · version ${doc.version}` : ""}{versions ? ` (${versions} older)` : ""}
        <br />{doc.section === "private" ? "Only you can see this" : doc.viewed_by.length ? `Viewed by ${doc.viewed_by.map((v) => first(v.name)).join(", ")}` : "Not viewed yet"}
      </div>
      {label && <span className={`badge ${cls}`} title={doc.text_error ?? ""}>{label}</span>}
      {!locked && doc.section !== "private" && (
        <textarea aria-label="Note for your client" placeholder="Add a one-line note for your client" value={note}
          onChange={(e) => setNote(e.target.value)} onBlur={() => note !== (doc.note ?? "") && save({ note })} />
      )}
      <div className="row">
        {!locked && <select aria-label="Section" value={doc.section} onChange={(e) => save({ section: e.target.value })}>
          {SECTIONS.map((s) => <option key={s} value={s}>{BROKER_SECTION_LABEL[s]}</option>)}
        </select>}
        <button className="mini" onClick={() => openDoc(doc.id, /pdf|image\/(png|jpeg)/.test(doc.mime_type)).catch((e) => onError(e.message))}>Open</button>
        {canSign && <button className="mini" style={{ fontWeight: 700 }} onClick={onSign}>Send for signature</button>}
        {!locked && <button className="mini" onClick={onReplace}>Replace</button>}
        {!locked && <button className="mini" onClick={() => confirm(`Remove ${doc.name}?`) && api(`docs/${doc.id}`, { method: "DELETE" }).then(onChanged, (e) => onError(e.message))}>Remove</button>}
      </div>
    </div>
  );
}

function ItemRow({ item, docs, locked, onChanged, onError }: { item: Item; docs: Doc[]; locked: boolean; onChanged: () => void; onError: (m: string) => void }) {
  const [label, setLabel] = useState(item.label);
  const [sign, setSign] = useState(item.sign_url ?? "");
  const [open, setOpen] = useState(false);
  const [k, tag] = statusOf(item);
  const patch = (body: object) => api(`items/${item.id}`, { method: "PATCH", body }).then(onChanged, (e) => onError(e.message));
  return (
    <li style={{ gridTemplateColumns: "auto minmax(0,1fr) auto", alignItems: "start" }}>
      <input type="checkbox" aria-label="Done" checked={item.done} disabled={locked} style={{ width: 20, height: 20, marginTop: 8 }}
        onChange={(e) => api(`items/${item.id}/done`, { body: { done: e.target.checked } }).then(onChanged, (er) => onError(er.message))} />
      <div>
        <input type="text" aria-label="Step" value={label} disabled={locked} onChange={(e) => setLabel(e.target.value)} onBlur={() => label.trim() && label !== item.label && patch({ label })} />
        {open && !locked && (
          <div className="row" style={{ marginTop: 6 }}>
            <select aria-label="Kind" value={item.kind} onChange={(e) => patch({ kind: e.target.value, who: e.target.value === "other" ? "other" : "client" })}>
              <option value="sign">Client signs</option><option value="upload">Client uploads</option><option value="review">Client reviews</option><option value="other">Someone else does it</option>
            </select>
            <select aria-label="Linked document" value={item.doc_id ?? ""} onChange={(e) => patch({ docId: e.target.value || null })}>
              <option value="">No document</option>{docs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            {item.kind === "sign" && <input type="text" placeholder="Signing link (DocuSign, Dropbox Sign…)" value={sign} onChange={(e) => setSign(e.target.value)}
              onBlur={() => sign !== (item.sign_url ?? "") && patch({ signUrl: sign || null })} />}
            <button className="mini" onClick={() => confirm("Remove this step?") && api(`items/${item.id}`, { method: "DELETE" }).then(onChanged, (e) => onError(e.message))}>Remove</button>
          </div>
        )}
      </div>
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <span className={`tag t-${k}`}>{tag}</span>
        {!locked && <button className="mini" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Done" : "Edit"}</button>}
      </div>
    </li>
  );
}

function AddItem({ dealId, onAdded, onError }: { dealId: string; onAdded: () => void; onError: (m: string) => void }) {
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState("review");
  return (
    <form className="row" style={{ marginTop: 10 }} onSubmit={async (e) => {
      e.preventDefault(); if (!label.trim()) return;
      try { await api(`deals/${dealId}/items`, { body: { label, kind } }); setLabel(""); onAdded(); } catch (err) { onError((err as Error).message); }
    }}>
      <input type="text" aria-label="New step" placeholder="Add a step, e.g. Upload proof of insurance" value={label} onChange={(e) => setLabel(e.target.value)}
        style={{ flex: 1, minWidth: 200, border: "1px solid var(--line)", borderRadius: 8, padding: "8px 10px", background: "var(--bg)" }} />
      <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "8px", background: "var(--bg)" }}>
        <option value="sign">Client signs</option><option value="upload">Client uploads</option><option value="review">Client reviews</option><option value="other">Someone else</option>
      </select>
      <button className="btn">Add</button>
    </form>
  );
}

function AddPerson({ dealId, role, onClose, onDone }: { dealId: string; role: "client" | "helper"; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ name: "", email: "", phone: "", relation: "", canAct: true, message: "" });
  const [error, setError] = useState("");
  return (
    <Dialog title={role === "client" ? "Add your client" : "Add family or an attorney"} onClose={onClose}>
      <p className="muted">They’ll get an email with their own link. No password: the first time on each device, we email them a 6-digit code.</p>
      {error && <div className="err">{error}</div>}
      <form onSubmit={async (e) => {
        e.preventDefault(); setError("");
        try { await api(`deals/${dealId}/people`, { body: { ...f, role } }); onDone(`Invitation sent to ${f.email}`); }
        catch (err) { setError((err as Error).message); }
      }}>
        <div className="two">
          <div className="fld"><label htmlFor="pn">Name</label><input id="pn" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          {role === "client"
            ? <div className="fld"><label htmlFor="pp">Phone (optional)</label><input id="pp" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
            : <div className="fld"><label htmlFor="pr">Who they are</label><input id="pr" placeholder="Daughter, attorney…" value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })} /></div>}
        </div>
        <div className="fld"><label htmlFor="pe">Email</label><input id="pe" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        {role === "helper" && <label style={{ display: "flex", gap: 8, alignItems: "center", margin: "4px 0 12px" }}>
          <input type="checkbox" checked={f.canAct} onChange={(e) => setF({ ...f, canAct: e.target.checked })} /> Can upload, tick off steps and send messages (untick for view only)</label>}
        <div className="fld"><label htmlFor="pm">Personal note in the email (optional)</label><textarea id="pm" rows={2} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></div>
        <div className="btns"><button className="btn p">Send invitation</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  );
}

function SendForSignature({ doc, people, items, onClose, onError }: {
  doc: Doc; people: Person[]; items: Item[]; onClose: () => void; onError: (m: string) => void;
}) {
  const signable = people.filter((p) => p.role === "client" || p.can_act);
  const [picked, setPicked] = useState<string[]>(signable.filter((p) => p.role === "client").map((p) => p.id));
  const signItems = items.filter((i) => i.kind === "sign" && !i.done);
  const [itemId, setItemId] = useState<string>(signItems.find((i) => i.doc_id === doc.id)?.id ?? signItems[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={`Send “${doc.name}” for signature`} onClose={onClose}>
      <p className="muted" style={{ fontSize: 16 }}>Next, DocuSign opens so you can drag signature and date fields onto the document, then press <b>Send</b>. Signers sign on their Doorstep page; DocuSign won’t email them separately.</p>
      <div className="fld checklist-choices"><label>Who signs</label>
        {signable.map((p) => (
          <label key={p.id} style={{ fontWeight: 400, display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={picked.includes(p.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, p.id] : picked.filter((x) => x !== p.id))} />
            {p.name} <span className="muted small">{p.role === "client" ? "client, signs first" : p.relation || "helper"}</span>
          </label>
        ))}
        <span className="small muted">View-only helpers can’t sign. Change that under People.</span>
      </div>
      {signItems.length > 0 && <div className="fld"><label htmlFor="si">Tick off this step when everyone has signed</label>
        <select id="si" value={itemId} onChange={(e) => setItemId(e.target.value)}>
          <option value="">None</option>{signItems.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
        </select></div>}
      <div className="btns">
        <button className="btn p" disabled={busy || !picked.length} onClick={async () => {
          setBusy(true);
          try { const r = await api<{ url: string }>(`docs/${doc.id}/sign`, { body: { signerIds: picked, itemId: itemId || null } }); window.location.href = r.url; }
          catch (e) { onError((e as Error).message); setBusy(false); }
        }}>{busy ? "Opening DocuSign…" : "Continue in DocuSign"}</button>
        <button className="btn" onClick={onClose}>Cancel</button>
      </div>
    </Dialog>
  );
}
