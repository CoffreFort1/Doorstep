"use client";
// The client's single page ("front door"): who their broker is, where things
// stand, the one next step, an Ask box, their to-do list, documents and messages.
// Also used, read-only, for the broker's "Preview as client".
import { useEffect, useRef, useState } from "react";
import { api, first, initials, telHref, statusOf, SECTION_LABEL, fmtD } from "@/lib/client";
import { Ring, DocIcon, DocDialog, Dialog, AskBox, Thread, useToast, type Msg } from "./ui";

export interface DoorData {
  deal: { id: string; address: string; city: string | null; state: string | null; kind: string; status: string };
  me: { name: string; role: "client" | "helper"; canAct: boolean };
  broker: { name: string; firm: string | null; phone: string | null; email: string };
  items: { id: string; label: string; kind: string; who: string; done: boolean; doc_id: string | null; sign_url: string | null }[];
  documents: { id: string; name: string; section: string; note: string | null; mime_type: string; scan_status: string; created_at: string; mine: boolean; viewed: boolean; comment_count: number }[];
  messages: Msg[];
  helpers: { id: string; relation: string | null; can_act: boolean; name: string; email: string }[];
  signatures?: { id: string; document_id: string; item_id: string | null; status: string; document_name: string; my_status: string; waiting_on_others: number }[];
}

const ACCEPT = "image/*,application/pdf,.pdf,.docx,.xlsx,.csv,.txt,.heic";

export function ClientDoor({ data, meId, preview = false, onChanged }: { data: DoorData; meId: string; preview?: boolean; onChanged: () => void }) {
  const [toast, toastNode] = useToast();
  const [doc, setDoc] = useState<DoorData["documents"][number] | null>(null);
  const [reviewItem, setReviewItem] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileIn = useRef<HTMLInputElement>(null);
  const uploadFor = useRef<string | null>(null);

  const { deal, me, broker } = data;
  const canAct = me.canAct && !preview && deal.status === "active";
  const items = data.items;
  const done = items.filter((i) => i.done).length;
  const sigs = data.signatures ?? [];
  const toSign = sigs.find((x) => ["sent", "delivered"].includes(x.status) && x.my_status === "pending" && x.waiting_on_others === 0);
  const sigFor = (i: DoorData["items"][number]) => sigs.find((x) => ["sent", "delivered"].includes(x.status) && x.my_status === "pending" &&
    (x.item_id === i.id || (i.kind === "sign" && i.doc_id === x.document_id)));
  const next = items.find((i) => !i.done && i.who === "client");
  const docById = (id: string | null) => data.documents.find((d) => d.id === id) ?? null;
  const err = (m: string) => toast(m);
  const guard = (fn: () => void) => () => { if (preview) toast("This is a preview of your client's page"); else fn(); };

  async function startSigning(requestId: string) {
    if (preview) { toast("This is a preview of your client's page"); return; }
    setBusy(true);
    try { const r = await api<{ url: string }>(`signatures/${requestId}/sign`, { method: "POST" }); window.location.href = r.url; }
    catch (e) { toast((e as Error).message); setBusy(false); }
  }
  useEffect(() => {
    if (typeof window === "undefined") return;
    const ev = new URLSearchParams(window.location.search).get("signed");
    if (!ev) return;
    const msg: Record<string, string> = {
      signing_complete: `Thank you, it’s signed. ${first(broker.name)} has been told.`, decline: "You declined to sign. Your broker will be in touch.",
      cancel: "No problem, you can sign later from this page.", session_timeout: "The signing page timed out. Press the button to try again.",
      ttl_expired: "The signing link expired. Press the button to try again.", viewing_complete: "You’ve viewed the document.",
    };
    toast(msg[ev] ?? "Welcome back.");
    window.history.replaceState(null, "", window.location.pathname);
  }, [broker.name, toast]);

  function startUpload(itemId: string | null) { uploadFor.current = itemId; fileIn.current?.click(); }
  async function upload(files: FileList) {
    setBusy(true);
    for (const f of Array.from(files)) {
      const form = new FormData();
      form.append("file", f);
      if (uploadFor.current) form.append("itemId", uploadFor.current);
      try { await api(`deals/${deal.id}/docs`, { form }); toast(`Thank you. ${first(broker.name)} has it.`); }
      catch (e) { toast((e as Error).message); }
    }
    setBusy(false); uploadFor.current = null; onChanged();
  }
  async function markDone(itemId: string) {
    try { await api(`items/${itemId}/done`, { body: { done: true } }); toast("Marked as done. Thank you!"); onChanged(); }
    catch (e) { toast((e as Error).message); }
  }
  function act(i: DoorData["items"][number]) {
    const sg = sigFor(i);
    if (sg && !i.done) { if (sg.waiting_on_others) toast("Someone else signs before you. We’ll email you when it’s your turn."); else startSigning(sg.id); return; }
    if (i.done || i.who !== "client") { const d = docById(i.doc_id); if (d) setDoc(d); return; }
    if (!canAct && !preview) { toast("You can view this deal, but changes are made by the client."); return; }
    if (preview) { toast("This is a preview of your client's page"); return; }
    if (i.kind === "upload") return startUpload(i.id);
    if (i.kind === "sign" && i.sign_url) { window.open(i.sign_url, "_blank", "noopener"); setReviewItem(i.id); return; }
    const d = docById(i.doc_id);
    setReviewItem(i.id);
    if (d) setDoc(d);
  }
  const nextLabel = (i: DoorData["items"][number]) =>
    i.kind === "upload" ? "Take a photo or choose a file" : i.kind === "sign" ? "Review and sign" : "Open it";

  const sections = ["review", "signed", "records", "from_client"] as const;
  const reviewing = reviewItem ? items.find((i) => i.id === reviewItem) : null;

  return (
    <div className="client">
      <div className="cwrap">
        <div className="callbar">
          <div className="face" aria-hidden="true">{initials(broker.name)}</div>
          <div className="t"><b>{broker.name}</b><small>Your broker{broker.firm ? ` · ${broker.firm}` : ""}{broker.phone ? ` · ${broker.phone}` : ""}</small></div>
          {broker.phone && <a className="callbtn" href={telHref(broker.phone)}><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 2l3 4-2 2a10 10 0 006 6l2-2 4 3-2 3C9 18 2 11 2 4z" fill="currentColor" /></svg>Call {first(broker.name)}</a>}
        </div>

        <h1 className="hello">Hello, {first(me.name)}</h1>
        <p className="addr">{deal.address}{deal.city ? `, ${deal.city}` : ""} · {deal.kind}</p>
        {me.role === "helper" && <p className="muted" style={{ marginTop: -10 }}>You’re helping with this deal{me.canAct ? "." : " (view only: you can read and ask questions)."}</p>}
        {deal.status !== "active" && <div className="lock" style={{ fontSize: 18 }}><b>This deal is closed.</b> Everything is saved here for you to read and download.</div>}

        <section className="porch" aria-label="Where things stand">
          <Ring done={done} total={items.length} size={200} />
          <div className="next">
            {deal.status !== "active" ? <h2>All done. Thank you!</h2>
              : toSign ? <>
                <small>Ready for your signature</small>
                <h2>{toSign.document_name}</h2>
                <button className="big" disabled={busy} onClick={() => startSigning(toSign.id)}>{busy ? "Opening…" : "Review and sign"}</button>
                <p className="small" style={{ margin: "8px 0 0", color: "var(--mute)" }}>Signing opens a secure DocuSign page, then brings you back here.</p>
              </> : next ? <>
                <small>Your next step</small>
                <h2>{next.label}</h2>
                <button className="big" disabled={busy} onClick={() => act(next)}>{busy ? "Uploading…" : nextLabel(next)}</button>
              </> : <>
                <p className="alldone">Nothing for you to do right now.</p>
                <p style={{ margin: "6px 0 0" }}>{first(broker.name)} will let you know when something is ready.</p>
              </>}
          </div>
        </section>

        {preview
          ? <div className="lock" style={{ margin: "26px 0" }}><b>Ask about your deal</b> appears here for your client. It only searches documents they can see, so it isn’t shown in this preview.</div>
          : <AskBox dealId={deal.id} onError={err} onOpenDoc={(id) => { const d = docById(id); if (d) setDoc(d); }}
              starters={["When is closing?", "What do I need to sign?", "How much is the commission?", "What did the inspection find?"]} />}

        <h2 className="ch">Your to-do list</h2>
        <ul className="todo">
          {items.map((i) => {
            const [k, label] = statusOf(i);
            return (
              <li key={i.id}>
                <button onClick={() => act(i)} disabled={i.who !== "client" && !i.doc_id}>
                  <span className={`dot d-${k}`} aria-hidden="true">{i.done ? "✓" : k === "you" ? "!" : "…"}</span>
                  <span>{i.label}</span>
                  <span className={`tag t-${k}`}>{label}</span>
                </button>
              </li>
            );
          })}
          {items.length === 0 && <li className="muted">Nothing on your list yet.</li>}
        </ul>

        {sections.map((s) => {
          const docs = data.documents.filter((d) => d.section === s);
          if (!docs.length) return null;
          return (
            <div key={s}>
              <h2 className="ch">{SECTION_LABEL[s]}</h2>
              <div className="cfiles">
                {docs.map((d) => (
                  <button key={d.id} className="cfile" onClick={() => setDoc(d)}>
                    <b><DocIcon section={d.section} />{d.name}</b>
                    {d.note && <span>{d.note}</span>}
                    <span className="small">
                      {d.scan_status !== "clean" ? "Being checked…" : !d.viewed && !d.mine ? <span className="badge wait">New</span> : fmtD(d.created_at)}
                      {d.comment_count > 0 && ` · ${d.comment_count} question${d.comment_count > 1 ? "s" : ""}`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}

        <h2 className="ch" id="msgs">Messages with {first(broker.name)}</h2>
        <div className="panel">
          <Thread dealId={deal.id} meId={meId} canSend={canAct} placeholder={`Write to ${first(broker.name)}`} initial={data.messages} onError={err} />
          {!canAct && !preview && deal.status === "active" && <p className="small muted">You can read messages. Only the client and helpers who can make changes can write here.</p>}
        </div>

        <div className="foot">
          {canAct && <button className="btn" onClick={() => startUpload(null)}>Send {first(broker.name)} a document</button>}
          {me.role === "client" && <button className="btn" onClick={guard(() => setInviting(true))}>Invite family or an attorney</button>}
          <button className="btn" onClick={() => window.print()}>Print this page</button>
        </div>
        {me.role === "client" && data.helpers.length > 0 && (
          <p className="small muted" style={{ marginTop: 12 }}>Also helping: {data.helpers.map((h) => `${h.name}${h.relation ? ` (${h.relation})` : ""}`).join(", ")}</p>
        )}
      </div>

      <input ref={fileIn} type="file" accept={ACCEPT} hidden multiple onChange={(e) => { if (e.target.files?.length) upload(e.target.files); e.target.value = ""; }} />

      {doc && (
        <DocDialog doc={doc} onError={err} canComment={!preview} onClose={() => { setDoc(null); setReviewItem(null); onChanged(); }}
          extra={reviewing && !reviewing.done && canAct ? (
            <button className="btn p" onClick={() => { markDone(reviewing.id); setDoc(null); setReviewItem(null); }}>
              {reviewing.kind === "sign" ? "I’ve signed it" : "I’ve read it"}</button>) : null} />
      )}
      {reviewing && !doc && reviewing.kind === "sign" && reviewing.sign_url && (
        <Dialog title={reviewing.label} onClose={() => setReviewItem(null)}>
          <p style={{ fontSize: 18 }}>The signing page opened in a new tab. When you’ve finished signing, come back and press the button below.</p>
          <div className="btns">
            <button className="btn p" onClick={() => { markDone(reviewing.id); setReviewItem(null); }}>I’ve signed it</button>
            <button className="btn" onClick={() => window.open(reviewing.sign_url!, "_blank", "noopener")}>Open the signing page again</button>
          </div>
        </Dialog>
      )}
      {inviting && <InviteHelper dealId={deal.id} brokerFirst={first(broker.name)} onClose={() => setInviting(false)} onDone={(m) => { setInviting(false); toast(m); onChanged(); }} />}
      {toastNode}
    </div>
  );
}

function InviteHelper({ dealId, brokerFirst, onClose, onDone }: { dealId: string; brokerFirst: string; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ name: "", email: "", relation: "", canAct: false });
  const [error, setError] = useState("");
  return (
    <Dialog title="Invite family or an attorney" onClose={onClose}>
      <p className="muted" style={{ fontSize: 17 }}>They’ll get their own link by email, so {brokerFirst} always knows who did what.</p>
      {error && <div className="err">{error}</div>}
      <form onSubmit={async (e) => {
        e.preventDefault(); setError("");
        try { await api(`deals/${dealId}/people`, { body: { ...f, role: "helper" } }); onDone(`Invitation sent to ${f.name}.`); }
        catch (err) { setError((err as Error).message); }
      }}>
        <div className="two">
          <div className="fld"><label htmlFor="hn">Their name</label><input id="hn" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="fld"><label htmlFor="hr">Who they are</label><input id="hr" placeholder="Daughter, attorney…" value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })} /></div>
        </div>
        <div className="fld"><label htmlFor="he">Their email</label><input id="he" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        <label style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 17, margin: "6px 0 14px" }}>
          <input type="checkbox" checked={f.canAct} onChange={(e) => setF({ ...f, canAct: e.target.checked })} style={{ width: 22, height: 22 }} />
          They can also upload, tick off steps and send messages for me
        </label>
        <div className="btns"><button className="btn p">Send invitation</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  );
}
