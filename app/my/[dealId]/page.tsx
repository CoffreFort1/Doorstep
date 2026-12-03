"use client";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api } from "@/lib/client";
import { ClientDoor, type DoorData } from "@/components/ClientDoor";
import { CenterBox, PlaygroundBar } from "@/components/Shell";

export default function MyDealPage() {
  const { dealId } = useParams<{ dealId: string }>();
  const [data, setData] = useState<DoorData | null>(null);
  const [meId, setMeId] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(() => api<DoorData>(`doors/${dealId}`).then(setData, (e) => setError(e.message)), [dealId]);
  useEffect(() => { load(); api<{ id: string }>("me").then((m) => setMeId(m.id)).catch(() => {}); }, [load]);
  if (error) return <CenterBox title="We couldn’t open this page" sub={error}><a href="/my">See your properties</a></CenterBox>;
  if (!data || !meId) return null;
  return <><PlaygroundBar /><ClientDoor data={data} meId={meId} onChanged={load} /></>;
}
