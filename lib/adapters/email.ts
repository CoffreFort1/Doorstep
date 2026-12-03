// Transactional email. With RESEND_API_KEY set, mail goes out through
// Resend; otherwise it is printed to the server console (development).
// In the test playground, emails are also kept in a small file so the
// in-app mailbox can show them, whichever process sent them.
import fs from "node:fs";
import path from "node:path";
import { env } from "../env";

export interface Mail { to: string; subject: string; text: string }
type Stored = Mail & { sentAt: string };

// Last messages sent in this process (tests read this).
const g = globalThis as unknown as { __outbox?: Stored[] };
export const outbox = (g.__outbox ??= []);

const mailboxFile = () => path.join(path.resolve(env.storageDir), "playground-mailbox.jsonl");

export async function sendEmail(mail: Mail) {
  const stored = { ...mail, sentAt: new Date().toISOString() };
  outbox.push(stored);
  if (outbox.length > 100) outbox.shift();
  if (env.playground) {
    fs.mkdirSync(path.dirname(mailboxFile()), { recursive: true });
    fs.appendFileSync(mailboxFile(), JSON.stringify(stored) + "\n", { mode: 0o600 });
  }
  if (!env.resendKey) {
    if (process.env.NODE_ENV !== "test") console.log(`\n[email] to=${mail.to}\nsubject: ${mail.subject}\n${mail.text}\n`);
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.emailFrom, to: [mail.to], subject: mail.subject, text: mail.text }),
  });
  if (!res.ok) throw new Error(`Email send failed: ${res.status} ${await res.text()}`);
}

/** Playground mailbox, newest first (only ever called when env.playground is on). */
export function playgroundMailbox(): Stored[] {
  try {
    return fs.readFileSync(mailboxFile(), "utf8").trim().split("\n").filter(Boolean).slice(-200).map((l) => JSON.parse(l)).reverse();
  } catch { return []; }
}
