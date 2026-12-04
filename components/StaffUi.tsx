"use client";
import { fmtD } from "@/lib/client";

export interface FirmRow {
  id: string; name: string; status: string; created_at: string; billing_status: string; comped: boolean;
  trial_ends_at: string | null; current_period_end: string | null; billed_seats: number | null; cancel_at_period_end: boolean;
  owner_name: string | null; owner_email: string | null; active_brokers: number; active_deals: number; last_active_at: string | null;
  state: string; canWrite: boolean; graceEndsAt: string | null;
}
export const STATE: Record<string, [string, string]> = {
  free: ["ok", "Free (billing off)"], comped: ["ok", "Comped"], setup: ["wait", "No card yet"], trial: ["ok", "Trial"],
  active: ["ok", "Paying"], grace: ["wait", "Payment problem"], read_only: ["warn", "Read-only"], suspended: ["warn", "Suspended"],
};

export function stateNote(f: Pick<FirmRow, "state" | "trial_ends_at" | "current_period_end" | "graceEndsAt" | "cancel_at_period_end">) {
  if (f.state === "trial" && f.trial_ends_at) return `ends ${fmtD(f.trial_ends_at)}`;
  if (f.state === "grace" && f.graceEndsAt) return `read-only from ${fmtD(f.graceEndsAt)}`;
  if (f.state === "active" && f.current_period_end) return `${f.cancel_at_period_end ? "ends" : "renews"} ${fmtD(f.current_period_end)}`;
  return "";
}
