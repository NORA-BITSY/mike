import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { OcrError } from "./ocr";
import { secondPassConfig, secondPassPages } from "./ocrSecondPass";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A stand-in for the Python that runs scripts/ocr_second_pass.py: prints
// what the test asks for and exits with its code, so the handling is
// exercised without PaddleOCR installed.
function fakePython(stdout: string, exitCode = 0): string {
  const dir = mkdtempSync(path.join(tmpdir(), "ocr2-test-"));
  dirs.push(dir);
  const bin = path.join(dir, "python");
  writeFileSync(bin, `#!/bin/sh\ncat <<'EOF'\n${stdout}\nEOF\nexit ${exitCode}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

function config(python: string) {
  return { ...secondPassConfig({ PDF_OCR_SECOND_PASS: "paddleocr" }), python };
}

describe("secondPassConfig", () => {
  it("is off unless asked for", () => {
    expect(secondPassConfig({}).enabled).toBe(false);
    expect(secondPassConfig({ PDF_OCR_SECOND_PASS: "tesseract" }).enabled).toBe(false);
    expect(secondPassConfig({ PDF_OCR_SECOND_PASS: "PaddleOCR" }).enabled).toBe(true);
  });

  it("bounds the pages read", () => {
    expect(secondPassConfig({}).pages).toBe(2);
    expect(secondPassConfig({ PDF_OCR_SECOND_PASS_PAGES: "50" }).pages).toBe(10);
    expect(secondPassConfig({ PDF_OCR_SECOND_PASS_PAGES: "-1" }).pages).toBe(2);
  });

  it("finds the script it ships with", () => {
    expect(existsSync(secondPassConfig({}).script)).toBe(true);
  });
});

describe("secondPassPages", () => {
  it("returns each page's text and confidence", async () => {
    const python = fakePython('{"pages": [{"text": "Case No. 2024JC000051", "confidence": 0.98}]}');
    await expect(secondPassPages("/tmp/in.pdf", config(python))).resolves.toEqual([
      { text: "Case No. 2024JC000051", confidence: 0.98 },
    ]);
  });

  it("refuses to run when off", async () => {
    await expect(secondPassPages("/tmp/in.pdf", secondPassConfig({}))).rejects.toMatchObject({
      kind: "ocr.unavailable",
    });
  });

  it.each([
    [2, "ocr.unreadable"],
    [3, "ocr.unavailable"],
    [1, "ocr.failed"],
  ])("maps exit code %i to %s", async (exitCode, kind) => {
    const error = await secondPassPages("/tmp/in.pdf", config(fakePython("", exitCode))).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(OcrError);
    expect(error).toMatchObject({ kind });
  });

  it("treats output that is not the expected JSON as a failure", async () => {
    await expect(
      secondPassPages("/tmp/in.pdf", config(fakePython("Traceback (most recent call last)"))),
    ).rejects.toMatchObject({ kind: "ocr.failed" });
  });

  it("reports a Python that is not there as unavailable", async () => {
    await expect(
      secondPassPages("/tmp/in.pdf", config("/nonexistent/python3")),
    ).rejects.toMatchObject({ kind: "ocr.unavailable" });
  });
});
