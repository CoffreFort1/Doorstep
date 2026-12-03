// Virus scanning. Uses ClamAV (clamdscan or clamscan) when installed.
// Without a scanner, files pass only when REQUIRE_VIRUS_SCAN is false
// (the development default); in production they stay hidden.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { env } from "../env";

const run = promisify(execFile);

async function which(cmd: string) {
  try { await run("which", [cmd]); return true; } catch { return false; }
}

const CLAMD_SOCKET = process.env.CLAMD_SOCKET || "/var/run/clamav/clamd.ctl";
const CLAM_DB_DIR = process.env.CLAMAV_DB_DIR || "/var/lib/clamav";

/** Use the clamd service when it is running, else clamscan if a virus database exists, else nothing. */
async function pickEngine(): Promise<"clamdscan" | "clamscan" | null> {
  if ((await which("clamdscan")) && (await fs.stat(CLAMD_SOCKET).then((s) => s.isSocket(), () => false))) return "clamdscan";
  const hasDb = await fs.readdir(CLAM_DB_DIR).then((f) => f.some((n) => /\.c[lv]d$/.test(n)), () => false);
  if ((await which("clamscan")) && hasDb) return "clamscan";
  return null;
}

export type ScanResult = { status: "clean" | "infected" | "pending"; engine: string; detail?: string };

export async function scanBuffer(data: Buffer): Promise<ScanResult> {
  const engine = await pickEngine();
  if (!engine) {
    if (env.requireVirusScan) return { status: "pending", engine: "none", detail: "No virus scanner installed" };
    return { status: "clean", engine: "none", detail: "No virus scanner installed (development mode)" };
  }
  const tmp = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "scan-")), "upload");
  await fs.writeFile(tmp, data, { mode: 0o600 });
  try {
    // --fdpass hands clamd the open file, so the scanner (its own user) never needs read access to our temp files.
    await run(engine, engine === "clamdscan" ? ["--no-summary", "--fdpass", tmp] : ["--no-summary", tmp], { timeout: 120_000 });
    return { status: "clean", engine };
  } catch (e) {
    const err = e as { code?: number; stdout?: string };
    if (err.code === 1) return { status: "infected", engine, detail: err.stdout?.trim() };
    return { status: "pending", engine, detail: "Scanner error" };
  } finally {
    await fs.rm(path.dirname(tmp), { recursive: true, force: true });
  }
}
