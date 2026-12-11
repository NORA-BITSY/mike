// OCR for PDFs that have pages without a text layer (scans, photos, faxes).
//
// Shells out to OCRmyPDF (https://ocrmypdf.readthedocs.io), which runs
// Tesseract on each page that has no text and lays the recognised words
// under the page image as an invisible text layer. Pages that already carry
// text are left alone (--skip-text), so a born-digital PDF with one scanned
// exhibit only pays for the exhibit.
//
// The output is a new PDF. Callers keep the uploaded bytes as the file of
// record and store the OCR output beside it as a searchable rendition: the
// original's hash must stay the hash of what the person filed.
//
// Configuration (all optional):
//   PDF_OCR            "auto" (default): run when ocrmypdf is installed;
//                      "off": never run.
//   OCRMYPDF_BIN       path to the ocrmypdf executable (default: on PATH).
//   PDF_OCR_LANGUAGES  Tesseract language codes joined by "+" (default "eng").
//   PDF_OCR_TIMEOUT_MS per-document limit (default 10 minutes).

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { AppError } from "./appError";

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const LANGUAGE_PATTERN = /^[a-z_]{3,8}(\+[a-z_]{3,8})*$/i;

export type OcrKind =
  | "ocr.unavailable"
  | "ocr.timeout"
  | "ocr.unreadable"
  | "ocr.failed";

export class OcrError extends AppError {
  constructor(kind: OcrKind, message: string, options?: { cause?: unknown }) {
    super(kind, message, options);
  }
}

export type OcrConfig = {
  enabled: boolean;
  binary: string | null;
  languages: string;
  timeoutMs: number;
};

let cachedBinary: { key: string; path: string | null } | null = null;

function isExecutable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveBinary(env: NodeJS.ProcessEnv): string | null {
  const configured = env.OCRMYPDF_BIN?.trim();
  const key = `${configured ?? ""}|${env.PATH ?? ""}`;
  if (cachedBinary?.key === key) return cachedBinary.path;
  let found: string | null = null;
  if (configured) {
    found = isExecutable(configured) ? configured : null;
  } else {
    for (const dir of (env.PATH ?? "").split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, "ocrmypdf");
      if (isExecutable(candidate)) {
        found = candidate;
        break;
      }
    }
  }
  cachedBinary = { key, path: found };
  return found;
}

export function ocrConfig(env: NodeJS.ProcessEnv = process.env): OcrConfig {
  const mode = (env.PDF_OCR ?? "auto").trim().toLowerCase();
  const languagesRaw = (env.PDF_OCR_LANGUAGES ?? "eng").trim();
  const languages = LANGUAGE_PATTERN.test(languagesRaw) ? languagesRaw : "eng";
  const timeoutRaw = Number(env.PDF_OCR_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_TIMEOUT_MS;
  if (mode === "off" || mode === "false" || mode === "0") {
    return { enabled: false, binary: null, languages, timeoutMs };
  }
  const binary = resolveBinary(env);
  return { enabled: !!binary, binary, languages, timeoutMs };
}

/** The arguments OCRmyPDF runs with; exported for the test that pins them. */
export function ocrArguments(
  inputPath: string,
  outputPath: string,
  languages: string,
): string[] {
  return [
    // Only pages with no text are recognised; text pages pass through.
    "--skip-text",
    // Scanned court papers arrive sideways and crooked. Both only touch the
    // pages being recognised.
    "--rotate-pages",
    "--deskew",
    // A plain PDF, not PDF/A: no Ghostscript re-render of the pages that
    // already had text, and nothing about them changes but the new layer.
    "--output-type",
    "pdf",
    "--jobs",
    "2",
    "--quiet",
    "-l",
    languages,
    inputPath,
    outputPath,
  ];
}

/**
 * OCR `inputPath` into a new PDF in `outputDirectory` and return its path.
 * Throws OcrError: `ocr.unavailable` when OCR is off or not installed (check
 * ocrConfig().enabled first to skip quietly), `ocr.unreadable` for a file
 * OCRmyPDF refuses (encrypted, malformed), `ocr.timeout`, or `ocr.failed`.
 */
export async function ocrPdf(
  inputPath: string,
  outputDirectory: string,
  config: OcrConfig = ocrConfig(),
): Promise<string> {
  if (!config.enabled || !config.binary) {
    throw new OcrError("ocr.unavailable", "PDF OCR is off or ocrmypdf is not installed");
  }
  await fs.promises.mkdir(outputDirectory, { recursive: true });
  const outputPath = path.join(outputDirectory, `${path.parse(inputPath).name}.ocr.pdf`);
  let stderr = "";
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      config.binary!,
      ocrArguments(inputPath, outputPath, config.languages),
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, config.timeoutMs);
    deadline.unref();
    child.stderr.on("data", (chunk) => {
      stderr = `${stderr}${String(chunk)}`.slice(-4_096);
    });
    child.once("error", (error) => {
      clearTimeout(deadline);
      reject(new OcrError("ocr.unavailable", "ocrmypdf could not be started", { cause: error }));
    });
    child.once("close", (code) => {
      clearTimeout(deadline);
      if (timedOut) {
        reject(new OcrError("ocr.timeout", `ocrmypdf timed out after ${config.timeoutMs}ms`));
      } else if (code === 0) {
        resolve();
      } else if (code === 2 || code === 8) {
        // 2: not a readable PDF; 8: encrypted. The bytes are the person's
        // and nothing here can fix them.
        reject(new OcrError("ocr.unreadable", `ocrmypdf refused the file (exit ${code})${stderr ? `: ${stderr}` : ""}`));
      } else {
        reject(new OcrError("ocr.failed", `ocrmypdf failed with exit code ${code ?? "unknown"}${stderr ? `: ${stderr}` : ""}`));
      }
    });
  });
  try {
    await fs.promises.access(outputPath, fs.constants.R_OK);
  } catch (error) {
    throw new OcrError("ocr.failed", "ocrmypdf exited without writing a PDF", { cause: error });
  }
  return outputPath;
}
