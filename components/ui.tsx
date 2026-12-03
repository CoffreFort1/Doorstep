"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import { api, fmtT, openDoc } from "@/lib/client";

export function Brand({ name = "Doorstep" }: { name?: string }) {
  return (
    <div className="brand">
      <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><rect x="3" y="4" width="24" height="24" rx="5" fill="var(--plum)" /><rect x="10" y="11" width="10" height="17" rx="2" fill="var(--bg)" /><circle cx="17.5" cy="20" r="1.4" fill="var(--plum)" /></svg>
      {name}
    </div>
  );
}

export function Ring({ done, total, size }: { done: number; total: number; size: number }) {
  const R = size / 2 - size * 0.09, C = 2 * Math.PI * R, sw = size * 0.11, f = total ? done / total : 0, big = size >= 150;
  return (
    <svg className={big ? "ring" : ""} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${done} of ${total} done`} style={{ flex: "none" }}>
      <circle cx={size / 2} cy={size / 2} r={R} fill="none" stroke="var(--graybg)" strokeWidth={sw} />
      <circle cx={size / 2} cy={size / 2} r={R} fill="none" stroke="var(--ok)" strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${C * f} ${C}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ transition: "stroke-dasharray .6s" }} />
      {big ? <>
        <text x="50%" y="46%" textAnchor="middle" fontSize={size * 0.2} fontWeight={700} fill="var(--ink)">{done} of {total}</text>
        <text x="50%" y="64%" textAnchor="middle" fontSize={size * 0.1} fill="var(--mute)">done</text>
      </> : <text x="50%" y="56%" textAnchor="middle" fontSize={size * 0.28} fontWeight={700} fill="var(--ink)">{done}/{total}</text>}
    </svg>
  );
}

export function DocIcon({ section }: { section: string }) {
  const fill = section === "signed" ? "var(--okbg)" : section === "review" ? "var(--waitbg)" : "var(--graybg)";
  return <svg width="22" height="26" viewBox="0 0 22 26" aria-hidden="true" style={{ flex: "none" }}><path d="M2 2h12l6 6v16H2z" fill={fill} stroke="currentColor" strokeWidth="1.4" /><path d="M14 2v6h6" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="ov" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dlg">
        <button className="x" aria-label="Close" onClick={onClose}>×</button>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function useToast() {
  const [msg, setMsg] = useState("");
  const t = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((m: string) => { setMsg(m); clearTimeout(t.current); t.current = setTimeout(() => setMsg(""), 3000); }, []);
  const node = msg ? <div className="toast" role="status">{msg}</div> : null;
  return [show, node] as const;
}

export interface Msg { id: string; text: string; created_at: string; sender_id: string; sender_name: string | null; sender_role: string }

/** Conversation between the broker and the client side, refreshed every few seconds. */
export function Thread({ dealId, meId, canSend, placeholder, initial, onError }: {
  dealId: string; meId: string; canSend: boolean; placeholder: string; initial?: Msg[]; onError: (m: string) => void;
}) {
  const [msgs, setMsgs] = useState<Msg[]>(initial ?? []);
  const [text, setText] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<string | undefined>(undefined);
  useEffect(() => { last.current = msgs.at(-1)?.created_at; if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [msgs]);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const r = await api<Msg[]>(`deals/${dealId}/messages${last.current ? `?after=${encodeURIComponent(last.current)}` : ""}`).catch(() => null);
      if (alive && r?.length) setMsgs((m) => [...m, ...r.filter((x) => !m.some((y) => y.id === x.id))]);
    };
    if (!initial) api<Msg[]>(`deals/${dealId}/messages`).then((r) => alive && setMsgs(r)).catch(() => {});
    const h = setInterval(tick, 5000);
    return () => { alive = false; clearInterval(h); };
  }, [dealId, initial]);
  return (
    <div>
      <div className="thread" ref={box} aria-live="polite">
        {msgs.length === 0 && <p className="muted" style={{ margin: 4 }}>No messages yet.</p>}
        {msgs.map((m) => (
          <div key={m.id} className={`msg ${m.sender_id === meId ? "me" : ""}`}>
            <div className="by">{m.sender_id === meId ? "You" : m.sender_name ?? "Former member"} · {fmtT(m.created_at)}</div>
            <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{m.text}</div>
          </div>
        ))}
      </div>
      {canSend && (
        <form className="compose" onSubmit={async (e) => {
          e.preventDefault();
          const t = text.trim(); if (!t) return;
          try {
            const r = await api<{ id: string; created_at: string }>(`deals/${dealId}/messages`, { body: { text: t } });
            setMsgs((m) => [...m, { id: r.id, text: t, created_at: r.created_at, sender_id: meId, sender_name: "You", sender_role: "" }]);
            setText("");
          } catch (err) { onError((err as Error).message); }
        }}>
          <input placeholder={placeholder} aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="round p" aria-label="Send"><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10l16-8-6 16-2-6z" fill="currentColor" /></svg></button>
        </form>
      )}
    </div>
  );
}

interface Comment { id: string; page: number | null; text: string; created_at: string; resolved_at: string | null; author_name: string | null; mine: boolean }

/** A document: open it, read the broker's note, and ask questions about it. */
export function DocDialog({ doc, onClose, extra, canComment = true, onError }: {
  doc: { id: string; name: string; note?: string | null; mime_type?: string; scan_status?: string };
  onClose: () => void; extra?: React.ReactNode; canComment?: boolean; onError: (m: string) => void;
}) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [text, setText] = useState("");
  const [page, setPage] = useState("");
  const load = useCallback(() => api<Comment[]>(`docs/${doc.id}/comments`).then(setComments).catch((e) => onError(e.message)), [doc.id, onError]);
  useEffect(() => { load(); }, [load]);
  const viewable = !doc.mime_type || /pdf|image\/(png|jpeg)/.test(doc.mime_type);
  return (
    <Dialog title={doc.name} onClose={onClose}>
      {doc.note && <p className="cmt" style={{ fontSize: 18 }}>{doc.note}</p>}
      <div className="btns" style={{ margin: "14px 0" }}>
        {viewable && <button className="btn p" onClick={() => openDoc(doc.id, true).catch((e) => onError(e.message))}>Open the document</button>}
        <button className="btn" onClick={() => openDoc(doc.id, false).catch((e) => onError(e.message))}>Download</button>
        {extra}
      </div>
      <h3 style={{ fontSize: 19, margin: "18px 0 6px" }}>Questions and comments</h3>
      {comments?.length === 0 && <p className="muted">No questions yet.</p>}
      {comments?.map((c) => (
        <div key={c.id} className={`cmt ${c.resolved_at ? "res" : ""}`}>
          <b>{c.mine ? "You" : c.author_name}</b>{c.page ? ` · page ${c.page}` : ""} · <span className="muted">{fmtT(c.created_at)}</span>{c.resolved_at ? " · answered" : ""}
          <div>{c.text}</div>
        </div>
      ))}
      {canComment && (
        <form style={{ marginTop: 12 }} onSubmit={async (e) => {
          e.preventDefault();
          if (!text.trim()) return;
          try { await api(`docs/${doc.id}/comments`, { body: { text, page: page ? Number(page) : null } }); setText(""); setPage(""); load(); }
          catch (err) { onError((err as Error).message); }
        }}>
          <div className="fld"><label htmlFor="cq">Ask a question about this document</label>
            <textarea id="cq" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example: What does section 4 mean?" /></div>
          <div className="row">
            <label htmlFor="cp" className="small muted">Page (optional)</label>
            <input id="cp" inputMode="numeric" value={page} onChange={(e) => setPage(e.target.value.replace(/\D/g, ""))} style={{ width: 80, border: "1px solid var(--line)", borderRadius: 8, padding: "6px 8px" }} />
            <button className="btn p">Send question</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

interface AskResult {
  found: boolean; answer: string | null; aiConfigured: boolean;
  citations: { n: number; documentId: string; documentName: string; label: string }[];
  results: { n: number; documentId: string; documentName: string; label: string; snippet: string }[];
}

/** "Ask about your deal": search the documents you can see, by typing or speaking. */
export function AskBox({ dealId, starters, onOpenDoc, onError, big = true }: {
  dealId: string; starters: string[]; onOpenDoc: (id: string) => void; onError: (m: string) => void; big?: boolean;
}) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<AskResult | null>(null);
  const [listening, setListening] = useState(false);
  const speech = typeof window !== "undefined" && ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  async function ask(question: string) {
    if (!question.trim()) return;
    setBusy(true); setRes(null);
    try { setRes(await api<AskResult>(`deals/${dealId}/ask`, { body: { question } })); }
    catch (e) { onError((e as Error).message); }
    finally { setBusy(false); }
  }
  function listen() {
    const r = new speech(); r.lang = navigator.language || "en-US"; r.interimResults = false;
    r.onresult = (e: any) => { const t = e.results[0][0].transcript; setQ(t); ask(t); };
    r.onend = () => setListening(false); r.onerror = () => setListening(false);
    setListening(true); r.start();
  }
  const parts = (res?.answer ?? "").split(/(\[\d+(?:\s*,\s*\d+)*\])/g);
  return (
    <section className="ask">
      <form onSubmit={(e) => { e.preventDefault(); ask(q); }}>
        <label htmlFor="askq" style={big ? undefined : { fontSize: 17 }}>Ask about your deal</label>
        <div className="askrow">
          <input id="askq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a question, like “when is closing?”" maxLength={1000} />
          {speech && <button type="button" className="mic" aria-label={listening ? "Listening…" : "Speak your question"} onClick={listen} style={listening ? { background: "var(--waitbg)" } : undefined}>
            <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="2" width="8" height="13" rx="4" fill="currentColor" /><path d="M5 11a7 7 0 0014 0M12 18v4" stroke="currentColor" strokeWidth="2" fill="none" /></svg></button>}
          <button className="btn p" disabled={busy} style={{ minHeight: 60, fontSize: 18 }}>{busy ? "…" : "Ask"}</button>
        </div>
      </form>
      <div className="starters">{starters.map((s) => <button key={s} onClick={() => { setQ(s); ask(s); }}>{s}</button>)}</div>
      {res && (
        <div className="results">
          {!res.found ? <div className="nomatch">{res.answer}</div> : <>
            {res.answer && (
              <div className="answerbox">{parts.map((p, i) => {
                const m = p.match(/^\[(.+)\]$/);
                if (!m) return <span key={i}>{p}</span>;
                return <span key={i}>{m[1].split(",").map((n) => {
                  const c = res.citations.find((x) => x.n === Number(n.trim())) ?? res.results.find((x) => x.n === Number(n.trim()));
                  return <button key={n} className="cite" title={c ? `${c.documentName}, ${c.label}` : ""} onClick={() => c && onOpenDoc(c.documentId)}>[{n.trim()}]</button>;
                })}</span>;
              })}</div>
            )}
            {!res.answer && <p className="muted" style={{ margin: 0 }}>Here’s where your documents mention that:</p>}
            {(res.answer ? res.results.filter((r) => res.citations.some((c) => c.n === r.n)) : res.results).map((r) => (
              <button key={r.n} className="hit" onClick={() => onOpenDoc(r.documentId)}>
                <b>{r.documentName} <span className="small">· {r.label}</span></b>
                <span dangerouslySetInnerHTML={{ __html: r.snippet }} />
              </button>
            ))}
          </>}
        </div>
      )}
    </section>
  );
}
