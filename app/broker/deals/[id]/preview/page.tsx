"use client";
// "See client view": the client's page exactly as they see it (private
// documents and files still being virus-checked are left out), read-only.
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api } from "@/lib/client";
import { ClientDoor, type DoorData } from "@/components/ClientDoor";

export default function Preview() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<DoorData | null>(null);
  const [clientId, setClientId] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const [d, me] = await Promise.all([api(`deals/${id}`), api("me")]);
      const client = d.people.find((p: any) => p.role === "client");
      setClientId(client?.user_id ?? "none");
      setData({
        deal: d.deal,
        me: { name: client?.name ?? "your client", role: "client", canAct: true },
        broker: { name: me.name, firm: me.firm, phone: me.phone, email: me.email },
        items: d.items,
        documents: d.documents.filter((x: any) => !x.replaced_by && x.section !== "private" && x.scan_status === "clean")
          .map((x: any) => ({ ...x, mine: x.from_client, viewed: x.viewed_by.some((v: any) => v.name === client?.name), comment_count: d.comments.filter((c: any) => c.document_id === x.id).length })),
        messages: d.messages,
        helpers: d.people.filter((p: any) => p.role === "helper"),
      });
    } catch (e) { setError((e as Error).message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  if (error) return <div className="empty">{error}</div>;
  if (!data) return null;
  return (
    <>
      <div className="lock" style={{ borderRadius: 0, margin: 0, textAlign: "center" }}>
        <b>Preview:</b> this is what {data.me.name} sees. Buttons are turned off here. Private documents are hidden from them.
      </div>
      <ClientDoor data={data} meId={clientId} preview onChanged={load} />
    </>
  );
}
