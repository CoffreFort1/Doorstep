import type { Db } from "../db";
import type { Ctx } from "../audit";
import { forbidden, notFound } from "../errors";

export interface Access {
  deal: { id: string; address: string; city: string | null; state: string | null; kind: string; status: string; broker_id: string; firm_id: string };
  isBroker: boolean;
  role: "broker" | "client" | "helper";
  canAct: boolean;
}

export const isUuid = (s: unknown) => typeof s === "string" && /^[0-9a-f-]{36}$/i.test(s);

/** Membership first: RLS returns no deal row to anyone outside it. */
export async function access(db: Db, ctx: Ctx, dealId: string, need: { broker?: boolean; act?: boolean } = {}): Promise<Access> {
  if (!isUuid(dealId)) throw notFound("Deal not found");
  const row = (await db.query(
    `select d.id, d.address, d.city, d.state, d.kind, d.status, d.broker_id, d.firm_id,
            app.person_role(d.id) as role, app.can_act(d.id) as can_act, app.is_broker_of(d.id) as broker_side
     from deals d where d.id = $1`, [dealId])).rows[0];
  if (!row) throw notFound("Deal not found");
  const isBroker = !!row.broker_side;
  if (need.broker && !isBroker) throw forbidden("Only your broker can do this");
  if (need.act && !row.can_act) throw forbidden(row.status !== "active" ? "This deal is closed" : "You can view this deal but not make changes");
  const { role, can_act, broker_side: _b, ...deal } = row;
  return { deal, isBroker, role: isBroker ? "broker" : role, canAct: !!can_act };
}
