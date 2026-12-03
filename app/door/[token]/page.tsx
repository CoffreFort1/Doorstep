"use client";
// A client's or helper's personal link. Opening it on a new device asks for a
// 6-digit code emailed to them; after that the device stays signed in.
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api } from "@/lib/client";
import { CenterBox, PlaygroundBar } from "@/components/Shell";

interface Info { firstName: string; address: string; brokerName: string; brokerFirm: string | null; maskedEmail: string; dealId: string; signedIn: boolean }

export default function DoorPage() {
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = useState<Info | null>(null);
  const [step, setStep] = useState<"start" | "code">("start");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Info>(`door/${token}`).then((i) => {
      if (i.signedIn) window.location.replace(`/my/${i.dealId}`);
      else setInfo(i);
    }, (e) => setError(e.message));
  }, [token]);

  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };

  if (!info) return <><PlaygroundBar /><CenterBox title={error ? "This link isn’t working" : "One moment…"} sub={error || undefined} /></>;

  return (
    <div className="client">
      <PlaygroundBar />
      <CenterBox title={`Hello, ${info.firstName}`} sub={<>{info.brokerName}{info.brokerFirm ? ` of ${info.brokerFirm}` : ""} set up a page for <b>{info.address}</b>.</>}>
        {error && <div className="err">{error}</div>}
        {step === "start" ? <>
          <p style={{ fontSize: 18 }}>To make sure it’s you, we’ll email a 6-digit code to <b>{info.maskedEmail}</b>.</p>
          <button className="big" disabled={busy} onClick={() => run(async () => { await api(`door/${token}/code`, { method: "POST" }); setStep("code"); })}>Email me a code</button>
        </> : <>
          <p style={{ fontSize: 18 }}>We sent a code to <b>{info.maskedEmail}</b>. It works for 10 minutes.</p>
          <form onSubmit={(e) => { e.preventDefault(); run(async () => { const r = await api<{ dealId: string }>(`door/${token}/verify`, { body: { code } }); window.location.replace(`/my/${r.dealId}`); }); }}>
            <label htmlFor="code" style={{ fontWeight: 700, fontSize: 18 }}>Your code</label>
            <input id="code" className="codein" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={7}
              value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ""))} style={{ margin: "8px 0 14px" }} />
            <button className="big" disabled={busy || code.replace(/\D/g, "").length !== 6}>Open my page</button>
          </form>
          <p style={{ marginTop: 14, fontSize: 17 }}>Didn’t get it? Check your spam folder, or <button className="linkbtn" onClick={() => run(async () => { await api(`door/${token}/code`, { method: "POST" }); setCode(""); })}>send a new code</button>.</p>
        </>}
        <p className="small muted" style={{ marginTop: 16 }}>After this, this phone or computer remembers you for {30} days.</p>
      </CenterBox>
    </div>
  );
}
