// Optional second OCR pass with PaddleOCR, for the first pages of a PDF.
//
// OCRmyPDF (src/lib/ocr.ts) stays the OCR step for every upload. On the
// docket sample PaddleOCR read case numbers on scans more reliably (21 of 22
// against Tesseract's 17) but took about 20 seconds a page on CPU, so it runs
// only when a check on the first pass's text fails, and only on the first
// pages, where a court paper prints its case number.
//
// PaddleOCR is a Python package with large models and is not in the default
// image. It runs through backend/scripts/ocr_second_pass.py.
//
// Configuration (all optional; off unless PDF_OCR_SECOND_PASS is set):
//   PDF_OCR_SECOND_PASS         "paddleocr" to turn it on; anything else is off.
//   PDF_OCR_SECOND_PASS_PYTHON  the Python with paddleocr and pypdfium2
//                               installed (default "python3" on PATH).
//   PDF_OCR_SECOND_PASS_SCRIPT  the script (default scripts/ocr_second_pass.py
//                               under the backend directory).
//   PDF_OCR_SECOND_PASS_PAGES   pages to read from the start (default 2, max 10).
//   PDF_OCR_SECOND_PASS_TIMEOUT_MS  per-document limit (default 5 minutes).

import { spawn } from "node:child_process";
import path from "node:path";

import { OcrError } from "./ocr";

const DEFAULT_PAGES = 2;
const MAX_PAGES = 10;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
/** Text a page can return; the case-number check needs far less. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export type SecondPassConfig = {
  enabled: boolean;
  python: string;
  script: string;
  pages: number;
  timeoutMs: number;
};

export type SecondPassPage = { text: string; confidence: number };

export function secondPassConfig(env: NodeJS.ProcessEnv = process.env): SecondPassConfig {
  const mode = (env.PDF_OCR_SECOND_PASS ?? "").trim().toLowerCase();
  const pagesRaw = Number(env.PDF_OCR_SECOND_PASS_PAGES);
  const pages =
    Number.isInteger(pagesRaw) && pagesRaw > 0 ? Math.min(pagesRaw, MAX_PAGES) : DEFAULT_PAGES;
  const timeoutRaw = Number(env.PDF_OCR_SECOND_PASS_TIMEOUT_MS);
  return {
    enabled: mode === "paddleocr",
    python: env.PDF_OCR_SECOND_PASS_PYTHON?.trim() || "python3",
    script:
      env.PDF_OCR_SECOND_PASS_SCRIPT?.trim() ||
      path.resolve(__dirname, "../../scripts/ocr_second_pass.py"),
    pages,
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_TIMEOUT_MS,
  };
}

function parsePages(stdout: string): SecondPassPage[] {
  const parsed: unknown = JSON.parse(stdout);
  const pages = (parsed as { pages?: unknown }).pages;
  if (!Array.isArray(pages)) throw new Error("no pages in second-pass output");
  return pages.map((page) => {
    const { text, confidence } = page as { text?: unknown; confidence?: unknown };
    return {
      text: typeof text === "string" ? text : "",
      confidence: typeof confidence === "number" ? confidence : 0,
    };
  });
}

/**
 * Read the first pages of `pdfPath` with PaddleOCR. Throws OcrError:
 * `ocr.unavailable` when the pass is off or PaddleOCR is not installed,
 * `ocr.unreadable` for a PDF it cannot open, `ocr.timeout`, or `ocr.failed`.
 */
export async function secondPassPages(
  pdfPath: string,
  config: SecondPassConfig = secondPassConfig(),
): Promise<SecondPassPage[]> {
  if (!config.enabled) {
    throw new OcrError("ocr.unavailable", "the second OCR pass is off");
  }
  const { code, stdout, timedOut, overflow } = await new Promise<{
    code: number | null;
    stdout: string;
    timedOut: boolean;
    overflow: boolean;
  }>((resolve, reject) => {
    const child = spawn(config.python, ["-I", config.script, pdfPath, String(config.pages)], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let overflow = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, config.timeoutMs);
    deadline.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    child.once("error", (error) => {
      clearTimeout(deadline);
      reject(new OcrError("ocr.unavailable", "the second OCR pass could not be started", { cause: error }));
    });
    child.once("close", (exitCode) => {
      clearTimeout(deadline);
      resolve({ code: exitCode, stdout: Buffer.concat(chunks).toString("utf8"), timedOut, overflow });
    });
  });
  if (timedOut) {
    throw new OcrError("ocr.timeout", `the second OCR pass timed out after ${config.timeoutMs}ms`);
  }
  if (overflow) throw new OcrError("ocr.failed", "the second OCR pass wrote too much output");
  if (code === 2) throw new OcrError("ocr.unreadable", "the second OCR pass could not open the PDF");
  if (code === 3) throw new OcrError("ocr.unavailable", "PaddleOCR is not installed");
  if (code !== 0) {
    throw new OcrError("ocr.failed", `the second OCR pass failed with exit code ${code ?? "unknown"}`);
  }
  try {
    return parsePages(stdout);
  } catch (error) {
    throw new OcrError("ocr.failed", "the second OCR pass wrote unreadable output", { cause: error });
  }
}
