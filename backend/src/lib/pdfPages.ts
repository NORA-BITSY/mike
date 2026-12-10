// Cut a page range out of a PDF into a new file, without re-rendering it:
// the pages keep their text layer, images and fonts as they were.
//
// Uses the qpdf command when it is installed, otherwise pikepdf (the
// Python binding to the same library), which the backend image already has
// because OCRmyPDF depends on it. Both run as separate programs on local
// files; nothing is sent anywhere.

import { spawn } from "node:child_process";

export class PdfPagesError extends Error {
  constructor(
    readonly kind: "pdf_pages.unavailable" | "pdf_pages.failed",
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "PdfPagesError";
  }
}

const TIMEOUT_MS = 120_000;

function run(command: string, args: string[]): Promise<{ code: number | null; missing: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"], timeout: TIMEOUT_MS });
    child.stderr.resume();
    child.on("error", (error: NodeJS.ErrnoException) => resolve({ code: null, missing: error.code === "ENOENT" }));
    child.on("close", (code) => resolve({ code, missing: false }));
  });
}

// Reads paths and the 1-based range from argv; nothing is interpolated.
const PIKEPDF = [
  "import sys",
  "try:",
  "    import pikepdf",
  "except ImportError:",
  "    sys.exit(42)",
  "src, dst, a, b = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])",
  "with pikepdf.open(src) as pdf:",
  "    out = pikepdf.new()",
  "    out.pages.extend(pdf.pages[a - 1:b])",
  "    out.save(dst)",
].join("\n");

/**
 * Write pages first..last (1-based, inclusive) of source to destination.
 * Throws PdfPagesError: "unavailable" when neither tool is installed.
 */
export async function extractPageRange(
  source: string,
  destination: string,
  first: number,
  last: number,
): Promise<void> {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first) {
    throw new PdfPagesError("pdf_pages.failed", "invalid page range");
  }
  const qpdf = await run("qpdf", ["--empty", "--pages", source, `${first}-${last}`, "--", destination]);
  // qpdf exits 3 for warnings with a usable output file.
  if (qpdf.code === 0 || qpdf.code === 3) return;
  if (!qpdf.missing) {
    throw new PdfPagesError("pdf_pages.failed", `qpdf exited with ${qpdf.code}`);
  }
  const py = await run("python3", ["-I", "-c", PIKEPDF, source, destination, String(first), String(last)]);
  if (py.code === 0) return;
  if (py.missing) {
    throw new PdfPagesError("pdf_pages.unavailable", "neither qpdf nor python3 is installed");
  }
  throw new PdfPagesError(
    py.code === 42 ? "pdf_pages.unavailable" : "pdf_pages.failed",
    `pikepdf exited with ${py.code}`,
  );
}
