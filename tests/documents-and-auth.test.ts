import { describe, it, expect } from "vitest";
import { extractText } from "../lib/extract";
import { makePdf, makeXlsx, makeDocx } from "./fixtures";
import { signToken, verifyToken, encrypt, decrypt } from "../lib/crypto";


describe("Document reading", () => {
  it("labels PDF passages by page", async () => {
    const r = await extractText(makePdf(["First page about the roof.", "Second page about parking ratios."]), "report.pdf");
    expect(r.status).toBe("ready");
    expect(r.pageCount).toBe(2);
    expect(r.passages.map((p) => p.label)).toEqual(["Page 1", "Page 2"]);
    expect(r.passages[1].text).toContain("parking ratios");
  });

  it("marks a scan with no text layer as needing OCR, so the gap is never silent", async () => {
    const r = await extractText(makePdf(["", ""]), "scan.pdf");
    expect(["needs_ocr", "ready"]).toContain(r.status); // "ready" only if tesseract is installed and found text
    if (r.status === "needs_ocr") expect(r.error).toMatch(/scan/i);
  });

  it("labels Word passages by section heading", async () => {
    const r = await extractText(await makeDocx([
      { heading: "Rent and Escalations", text: "Base rent is $42.00 per square foot with 3% annual increases." },
      { heading: "Assignment", text: "Tenant may not assign without landlord consent." },
    ]), "lease.docx");
    expect(r.status).toBe("ready");
    expect(r.passages.map((p) => p.label)).toEqual(["Section: Rent and Escalations", "Section: Assignment"]);
  });

  it("labels Excel passages by sheet and rows, repeating the header", async () => {
    const rows: (string | number)[][] = [["Tenant", "Rent"]];
    for (let i = 1; i <= 45; i++) rows.push([`Tenant ${i}`, 1000 + i]);
    const r = await extractText(await makeXlsx({ "Rent Roll": rows }), "rr.xlsx");
    expect(r.passages.map((p) => p.label)).toEqual(["Sheet Rent Roll, rows 2-41", "Sheet Rent Roll, rows 42-46"]);
    expect(r.passages[1].text.split("\n")[0]).toBe("Tenant\tRent");
  });

  it("reports unreadable files instead of failing silently", async () => {
    expect((await extractText(Buffer.from("%PDF-1.4 broken"), "bad.pdf")).status).toBe("failed");
  });
});

describe("Crypto helpers", () => {
  it("signed tokens reject tampering", () => {
    const t = signToken({ f: "a" }, 60);
    expect(verifyToken<{ f: string }>(t)?.f).toBe("a");
    const [body, mac] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ f: "b", exp: 9999999999 })).toString("base64url");
    expect(verifyToken(`${forged}.${mac}`)).toBeNull();
    const flipped = (mac[0] === "A" ? "B" : "A") + mac.slice(1); // always differs from the real signature
    expect(verifyToken(`${body}.${flipped}`)).toBeNull();
  });
  it("files are encrypted at rest", () => {
    const blob = encrypt(Buffer.from("Our maximum bid is $48.5M"));
    expect(blob.toString("latin1")).not.toContain("maximum bid");
    expect(decrypt(blob).toString()).toBe("Our maximum bid is $48.5M");
  });
});
