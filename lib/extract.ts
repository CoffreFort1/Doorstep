// Text extraction for the AI index. Runs in the background worker.
// Produces passages labelled the way people cite documents:
//   PDF  -> "Page 3"
//   Word -> "Section: Rent and Escalations" (split at headings)
//   Excel/CSV -> "Sheet Rent Roll, rows 2-41"
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const run = promisify(execFile);
const MAX_PASSAGE = 1800;

export interface Passage { label: string; locator: Record<string, unknown>; text: string }
export type ExtractStatus = "ready" | "needs_ocr" | "failed" | "password_protected" | "unsupported";
export interface Extraction { status: ExtractStatus; passages: Passage[]; pageCount?: number; error?: string }

function chunk(text: string, max = MAX_PASSAGE): string[] {
  const paras = text.split(/\n{2,}|\r\n\r\n/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = []; let cur = "";
  for (const p of paras) {
    if (p.length > max) {
      if (cur) { out.push(cur); cur = ""; }
      for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max));
      continue;
    }
    if ((cur + "\n\n" + p).length > max && cur) { out.push(cur); cur = p; } else cur = cur ? cur + "\n\n" + p : p;
  }
  if (cur) out.push(cur);
  return out;
}

async function withTemp<T>(data: Buffer, ext: string, fn: (file: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "extract-"));
  const file = path.join(dir, "input" + ext);
  await fs.writeFile(file, data, { mode: 0o600 });
  try { return await fn(file); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

async function hasCommand(cmd: string) { try { await run("which", [cmd]); return true; } catch { return false; } }

// --- PDF: poppler's pdftotext (text layer), tesseract OCR when available ----
async function extractPdf(data: Buffer): Promise<Extraction> {
  return withTemp(data, ".pdf", async (file) => {
    let info = "";
    try { info = (await run("pdfinfo", [file])).stdout; } catch (e) {
      const msg = String((e as { stderr?: string }).stderr ?? e);
      if (/password|encrypt/i.test(msg)) return { status: "password_protected", passages: [], error: "The PDF is password-protected" };
      return { status: "failed", passages: [], error: "The PDF could not be opened" };
    }
    const pageCount = Number(info.match(/Pages:\s+(\d+)/)?.[1] ?? 0);
    let text: string;
    try {
      text = (await run("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], { maxBuffer: 256 * 1024 * 1024 })).stdout;
    } catch (e) {
      const msg = String((e as { stderr?: string }).stderr ?? e);
      if (/password/i.test(msg)) return { status: "password_protected", passages: [], pageCount, error: "The PDF is password-protected" };
      return { status: "failed", passages: [], pageCount, error: "Text could not be read from this PDF" };
    }
    const pages = text.split("\f");
    const passages: Passage[] = [];
    const emptyPages: number[] = [];
    pages.slice(0, pageCount || pages.length).forEach((p, i) => {
      const clean = p.replace(/[ \t]+/g, " ").trim();
      if (clean.length < 20) { emptyPages.push(i + 1); return; }
      for (const [k, c] of chunk(clean).entries()) {
        passages.push({ label: `Page ${i + 1}${k ? ` (part ${k + 1})` : ""}`, locator: { page: i + 1 }, text: c });
      }
    });
    if (emptyPages.length) {
      const ocr = await ocrPdfPages(file, emptyPages);
      passages.push(...ocr);
      passages.sort((a, b) => Number(a.locator.page) - Number(b.locator.page));
      const stillEmpty = emptyPages.length - new Set(ocr.map((o) => o.locator.page)).size;
      if (!passages.length) return { status: "needs_ocr", passages, pageCount, error: "This looks like a scan and OCR is not available" };
      if (stillEmpty > 0) return { status: "ready", passages, pageCount, error: `${stillEmpty} page(s) had no readable text` };
    }
    return { status: "ready", passages, pageCount };
  });
}

async function ocrPdfPages(file: string, pages: number[]): Promise<Passage[]> {
  if (!(await hasCommand("tesseract")) || !(await hasCommand("pdftoppm"))) return [];
  const out: Passage[] = [];
  const dir = path.dirname(file);
  for (const page of pages) {
    const prefix = path.join(dir, `p${page}`);
    try {
      await run("pdftoppm", ["-r", "300", "-gray", "-png", "-f", String(page), "-l", String(page), "-singlefile", file, prefix]);
      const text = (await run("tesseract", [prefix + ".png", "-", "--psm", "3"], { maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
      if (text.length >= 20) for (const [k, c] of chunk(text).entries())
        out.push({ label: `Page ${page}${k ? ` (part ${k + 1})` : ""} (OCR)`, locator: { page, ocr: true }, text: c });
    } catch { /* leave the page empty; status reports it */ }
  }
  return out;
}

async function extractImage(data: Buffer, ext: string): Promise<Extraction> {
  if (!(await hasCommand("tesseract"))) return { status: "needs_ocr", passages: [], error: "Images need OCR, which is not available" };
  return withTemp(data, ext, async (file) => {
    const text = (await run("tesseract", [file, "-"])).stdout.trim();
    if (text.length < 20) return { status: "failed", passages: [], error: "No readable text found in this image" };
    return { status: "ready", passages: chunk(text).map((c, k) => ({ label: `Image text${k ? ` (part ${k + 1})` : ""} (OCR)`, locator: { ocr: true }, text: c })) };
  });
}

// --- Word: split at headings -----------------------------------------------
async function extractDocx(data: Buffer): Promise<Extraction> {
  const mammoth = await import("mammoth");
  const { value: html } = await mammoth.convertToHtml({ buffer: data });
  const decode = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").trim();
  const blocks = html.split(/(?=<h[1-3][^>]*>)/);
  const passages: Passage[] = [];
  let n = 0;
  for (const block of blocks) {
    const heading = block.match(/^<h[1-3][^>]*>(.*?)<\/h[1-3]>/)?.[1];
    const title = heading ? decode(heading) : null;
    const body = block.replace(/^<h[1-3][^>]*>.*?<\/h[1-3]>/, "").split(/<\/p>|<\/li>|<\/tr>/).map(decode).filter(Boolean).join("\n\n");
    if (!body && !title) continue;
    n++;
    for (const [k, c] of chunk(body || title || "").entries()) {
      const label = title ? `Section: ${title.slice(0, 80)}` : `Section ${n}`;
      passages.push({ label: k ? `${label} (part ${k + 1})` : label, locator: { section: title ?? n }, text: title && !k ? `${title}\n\n${c}` : c });
    }
  }
  if (!passages.length) return { status: "failed", passages, error: "No text found in this document" };
  return { status: "ready", passages };
}

// --- Excel / CSV: rows in blocks, header repeated ---------------------------
const ROWS_PER_PASSAGE = 40;
function rowsToPassages(sheet: string, rows: string[][], firstRow = 1): Passage[] {
  const out: Passage[] = [];
  const nonEmpty = rows.map((r, i) => ({ r, n: i + firstRow })).filter(({ r }) => r.some((c) => c.trim()));
  if (!nonEmpty.length) return out;
  const header = nonEmpty[0];
  const body = nonEmpty.slice(1);
  if (!body.length) return [{ label: `Sheet ${sheet}, row ${header.n}`, locator: { sheet, rows: [header.n, header.n] }, text: header.r.join("\t") }];
  for (let i = 0; i < body.length; i += ROWS_PER_PASSAGE) {
    const part = body.slice(i, i + ROWS_PER_PASSAGE);
    const a = part[0].n, b = part[part.length - 1].n;
    out.push({
      label: `Sheet ${sheet}, rows ${a}-${b}`, locator: { sheet, rows: [a, b] },
      text: [header.r.join("\t"), ...part.map(({ r }) => r.join("\t"))].join("\n"),
    });
  }
  return out;
}

async function extractXlsx(data: Buffer): Promise<Extraction> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(data as unknown as ArrayBuffer); } catch (e) {
    const msg = String(e);
    if (/encrypt|password|CFB/i.test(msg)) return { status: "password_protected", passages: [], error: "The workbook is password-protected" };
    return { status: "failed", passages: [], error: "The workbook could not be opened" };
  }
  const passages: Passage[] = [];
  wb.eachSheet((ws) => {
    const rows: string[][] = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: string[] = [];
      for (let c = 1; c <= ws.columnCount; c++) {
        const cell = row.getCell(c);
        let v: unknown = cell.value;
        if (v && typeof v === "object") {
          const o = v as { result?: unknown; text?: unknown; richText?: { text: string }[] };
          v = o.result ?? o.text ?? (o.richText ? o.richText.map((t) => t.text).join("") : v instanceof Date ? v.toISOString().slice(0, 10) : "");
        }
        cells.push(v == null ? "" : String(v));
      }
      rows.push(cells);
    }
    passages.push(...rowsToPassages(ws.name, rows));
  });
  if (!passages.length) return { status: "failed", passages, error: "The workbook has no data" };
  return { status: "ready", passages };
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

export async function extractText(data: Buffer, fileName: string): Promise<Extraction> {
  const ext = path.extname(fileName).toLowerCase();
  try {
    switch (ext) {
      case ".pdf": return await extractPdf(data);
      case ".docx": return await extractDocx(data);
      case ".xlsx": return await extractXlsx(data);
      case ".csv": {
        const p = rowsToPassages(path.basename(fileName), parseCsv(data.toString("utf8")));
        return p.length ? { status: "ready", passages: p } : { status: "failed", passages: [], error: "The file is empty" };
      }
      case ".txt": {
        const p = chunk(data.toString("utf8")).map((c, k) => ({ label: `Part ${k + 1}`, locator: { part: k + 1 }, text: c }));
        return p.length ? { status: "ready", passages: p } : { status: "failed", passages: [], error: "The file is empty" };
      }
      case ".png": case ".jpg": case ".jpeg": case ".tif": case ".tiff":
        return await extractImage(data, ext);
      default:
        return { status: "unsupported", passages: [], error: "This file type is not read by the assistant" };
    }
  } catch (e) {
    return { status: "failed", passages: [], error: `Could not read this file (${(e as Error).message.slice(0, 120)})` };
  }
}
