"use client";
// Browser-side helpers. The browser is never trusted: the server checks every call.

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; form?: FormData; quiet401?: boolean } = {}): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method: opts.method ?? (opts.body !== undefined || opts.form ? "POST" : "GET"),
    headers: opts.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    credentials: "same-origin",
  });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new ApiError(res.status, data?.error ?? "Something went wrong. Please try again.", data?.code);
    if (typeof window !== "undefined") {
      const onBroker = window.location.pathname.startsWith("/broker");
      if (res.status === 401 && !opts.quiet401) {
        if (onBroker) window.location.href = `/login?${err.code === "mfa_required" ? "step=mfa&" : ""}next=${encodeURIComponent(window.location.pathname)}`;
        else if (window.location.pathname.startsWith("/my")) window.location.href = "/signed-out";
      }
      if (err.code === "mfa_setup_required") window.location.href = "/broker/account?setup=mfa";
      const onStaff = window.location.pathname.startsWith("/staff");
      if (onStaff && (err.code === "staff_unauthenticated" || err.code === "staff_mfa_required") && !opts.quiet401 && !window.location.pathname.startsWith("/staff/login")) {
        window.location.href = `/staff/login?${err.code === "staff_mfa_required" ? "step=mfa&" : ""}next=${encodeURIComponent(window.location.pathname)}`;
      }
      if (err.code === "staff_mfa_setup_required") window.location.href = "/staff/account?setup=mfa";
    }
    throw err;
  }
  return data as T;
}

/** Opens a document through a fresh 5-minute link from the server. */
export async function openDoc(id: string, inline = true) {
  const win = inline ? window.open("about:blank", "_blank") : null; // open now so pop-up blockers allow it
  try {
    const { url } = await api<{ url: string }>(`docs/${id}/link`, { body: { inline } });
    if (win) win.location.href = url; else window.location.href = url;
  } catch (e) { win?.close(); throw e; }
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
export const first = (name?: string | null) => (name ?? "").split(" ")[0];
export const initials = (name?: string | null) => (name ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
export function fmtT(t: string) {
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
export const fmtD = (t: string) => new Date(t).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" });
export const daysSince = (t?: string | null) => (t ? Math.floor((Date.now() - new Date(t).getTime()) / 86400000) : null);
export const telHref = (phone?: string | null) => (phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : undefined);

export const SECTION_LABEL: Record<string, string> = {
  review: "Please review", signed: "Signed", records: "For your records", from_client: "From you", private: "Private (only you)",
};
export const BROKER_SECTION_LABEL: Record<string, string> = {
  review: "Please review", records: "For their records", signed: "Signed", from_client: "From the client", private: "Private (only you)",
};
export function statusOf(i: { done: boolean; who: string }): ["ok" | "you" | "oth", string] {
  return i.done ? ["ok", "Done"] : i.who === "client" ? ["you", "Waiting on you"] : ["oth", "Waiting on others"];
}
export function textBadge(d: { scan_status: string; text_status: string }) {
  if (d.scan_status === "pending") return ["wait", "Checking for viruses…"];
  if (d.scan_status === "infected") return ["warn", "Failed virus check"];
  return ({ ready: ["ok", "Searchable"], pending: ["", "Reading…"], needs_ocr: ["wait", "Scan: not searchable"],
    password_protected: ["wait", "Password-protected"], unsupported: ["", "Not searchable"], failed: ["warn", "Couldn't be read"] } as Record<string, string[]>)[d.text_status] ?? ["", ""];
}
