// "Who to call today": reasons a deal needs the broker's attention.
export interface DealCard {
  id: string; address: string; city: string | null; state: string | null; kind: string; status: string; created_at: string;
  client_name: string | null; client_last_seen: string | null; total: number; done: number; next_step: string | null;
  unread: number; open_comments: number; new_uploads: number;
  broker_id?: string; agent_name?: string | null;
}

export function stuck(d: DealCard): string[] {
  if (d.status !== "active") return [];
  const r: string[] = [];
  const first = d.client_name?.split(" ")[0];
  if (!d.client_name) r.push("No client added yet");
  else if (!d.client_last_seen) r.push(`${first} hasn’t opened the link yet`);
  else {
    const days = Math.floor((Date.now() - new Date(d.client_last_seen).getTime()) / 86400000);
    if (days >= 3 && d.next_step) r.push(`${first} hasn’t opened the link in ${days} days`);
  }
  if (d.unread) r.push(`${d.unread} message${d.unread > 1 ? "s" : ""} waiting for a reply`);
  if (d.open_comments) r.push(`${d.open_comments} open question${d.open_comments > 1 ? "s" : ""} on documents`);
  if (d.new_uploads) r.push(`${d.new_uploads} new document${d.new_uploads > 1 ? "s" : ""} from the client`);
  return r;
}
