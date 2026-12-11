import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ocrArguments, ocrConfig, ocrPdf, OcrError } from "./ocr";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "ocr-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A stand-in for ocrmypdf: copies input to output and exits with the code
// the test asks for, so the exit-code handling is exercised without
// Tesseract installed.
function fakeBinary(exitCode: number, writeOutput = true): string {
  const dir = tempDir();
  const bin = path.join(dir, "ocrmypdf");
  const body = [
    "#!/bin/sh",
    'in=""; out=""; for a; do in="$out"; out="$a"; done',
    writeOutput ? 'cp "$in" "$out"' : ":",
    `exit ${exitCode}`,
  ].join("\n");
  writeFileSync(bin, `${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

function inputPdf(): string {
  const file = path.join(tempDir(), "scan.pdf");
  writeFileSync(file, "%PDF-1.4\n%%EOF\n");
  return file;
}

describe("ocrConfig", () => {
  it("is off when PDF_OCR=off, whatever is installed", () => {
    const config = ocrConfig({ PDF_OCR: "off", OCRMYPDF_BIN: fakeBinary(0) });
    expect(config.enabled).toBe(false);
  });

  it("turns itself on in auto mode only when the binary exists", () => {
    expect(ocrConfig({ OCRMYPDF_BIN: fakeBinary(0) }).enabled).toBe(true);
    expect(ocrConfig({ OCRMYPDF_BIN: "/nonexistent/ocrmypdf" }).enabled).toBe(false);
    expect(ocrConfig({ PATH: tempDir() }).enabled).toBe(false);
  });

  it("finds ocrmypdf on PATH", () => {
    const bin = fakeBinary(0);
    expect(ocrConfig({ PATH: path.dirname(bin) }).binary).toBe(bin);
  });

  it("refuses a language value that is not a Tesseract code list", () => {
    expect(ocrConfig({ PDF_OCR_LANGUAGES: "eng+spa", PATH: "" }).languages).toBe("eng+spa");
    expect(ocrConfig({ PDF_OCR_LANGUAGES: "eng; rm -rf /", PATH: "" }).languages).toBe("eng");
  });
});

describe("ocrArguments", () => {
  it("only recognises pages without text and keeps a plain PDF", () => {
    const args = ocrArguments("/in.pdf", "/out.pdf", "eng");
    expect(args).toContain("--skip-text");
    expect(args).not.toContain("--force-ocr");
    expect(args.join(" ")).toContain("--output-type pdf");
    expect(args.slice(-2)).toEqual(["/in.pdf", "/out.pdf"]);
  });
});

describe("ocrPdf", () => {
  const config = (binary: string) => ({ enabled: true, binary, languages: "eng", timeoutMs: 10_000 });

  it("returns the searchable copy's path", async () => {
    const out = await ocrPdf(inputPdf(), tempDir(), config(fakeBinary(0)));
    expect(path.basename(out)).toBe("scan.ocr.pdf");
  });

  it("names an encrypted or unreadable file as the person's, not a failure", async () => {
    await expect(ocrPdf(inputPdf(), tempDir(), config(fakeBinary(8, false)))).rejects.toMatchObject({
      kind: "ocr.unreadable",
    });
    await expect(ocrPdf(inputPdf(), tempDir(), config(fakeBinary(2, false)))).rejects.toMatchObject({
      kind: "ocr.unreadable",
    });
  });

  it("reports other exits and a missing output as failures", async () => {
    await expect(ocrPdf(inputPdf(), tempDir(), config(fakeBinary(15, false)))).rejects.toMatchObject({
      kind: "ocr.failed",
    });
    await expect(ocrPdf(inputPdf(), tempDir(), config(fakeBinary(0, false)))).rejects.toMatchObject({
      kind: "ocr.failed",
    });
  });

  it("refuses to run when OCR is off", async () => {
    await expect(
      ocrPdf(inputPdf(), tempDir(), { enabled: false, binary: null, languages: "eng", timeoutMs: 1 }),
    ).rejects.toBeInstanceOf(OcrError);
  });
});
