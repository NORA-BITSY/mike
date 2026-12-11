// The case-number check on a filed case document (docs/cases.md, "OCR").
//
// One job per filing, queued by cases.documents.ts. It reads the searchable
// copy's text (the file as filed when there is no copy) and records whether
// the case's own number is in it as printed, only as a look-alike OCR
// misreading, or not at all (src/lib/caseNumber.ts). When the text layer
// does not show it as printed and the PaddleOCR second pass is configured
// (src/lib/ocrSecondPass.ts), the first pages are read again with it, and
// its reading is kept when it does better.
//
// The check reads only what the filer can still read, through the same
// reader as every other case path; a filer who has left the case ends it.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { checkCaseNumber, type CaseNumberCheck } from "../../lib/caseNumber";
import { inputHash, STAGE_VERSIONS } from "../../lib/ingest/inputHash";
import { NonRetryableJobError } from "../../lib/dbq/runner";
import type { DbJob } from "../../lib/dbq/types";
import { OcrError } from "../../lib/ocr";
import { secondPassConfig, secondPassPages } from "../../lib/ocrSecondPass";
import { extractPdfText } from "../../lib/pdfText";
import { downloadFile } from "../../lib/storage";
import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import { readCaseDocuments } from "./cases.documents";
import { requireMembership } from "./cases.shared";

export type CaseDocumentCheckPayload = {
  caseId: string;
  userId: string;
  caseDocumentId: string;
};

type Engine = "text_layer" | "paddleocr";

const RANK: Record<CaseNumberCheck["status"], number> = {
  not_found: 0,
  corrected: 1,
  matched: 2,
};

export async function handleCaseDocumentCheck(
  db: Db,
  job: DbJob,
): Promise<Record<string, unknown>> {
  const payload = job.payload as Partial<CaseDocumentCheckPayload>;
  const { caseId, userId, caseDocumentId } = payload;
  if (
    typeof caseId !== "string" ||
    typeof userId !== "string" ||
    typeof caseDocumentId !== "string" ||
    !isUuid(caseId) ||
    !isUuid(userId) ||
    !isUuid(caseDocumentId)
  ) {
    throw new NonRetryableJobError("invalid_payload");
  }

  const seat = await requireMembership(db, userId, caseId);
  if (!seat.ok) {
    if (seat.kind === "not_found") return { outcome: "skipped", reason: "not_on_case" };
    throw new Error("membership check failed");
  }
  const caseNumber = seat.data.case_number;
  if (!caseNumber) return { outcome: "skipped", reason: "no_case_number" };

  const rows = await readCaseDocuments(db, caseId, userId);
  if (!rows.ok) throw new Error("case documents could not be read");
  const row = rows.data.find((candidate) => candidate.id === caseDocumentId);
  if (!row) return { outcome: "skipped", reason: "not_found" };
  if (row.file_type !== "pdf") return { outcome: "skipped", reason: "not_pdf" };
  const key = row.pdf_storage_path ?? row.storage_path;
  if (!key) return { outcome: "skipped", reason: "no_file" };
  const config = secondPassConfig();
  const expected = inputHash("case_number_check", STAGE_VERSIONS.case_number_check, {
    content_sha256: row.content_sha256,
    reads: row.pdf_storage_path && row.pdf_storage_path !== row.storage_path ? "searchable_copy" : "original",
    case_number: caseNumber,
    second_pass: config.enabled,
  });
  const { data: prior, error: priorError } = await db
    .from("nora_case_document_checks")
    .select("input_hash")
    .eq("case_document_id", caseDocumentId)
    .maybeSingle();
  if (priorError) throw priorError;
  if ((prior as { input_hash: string | null } | null)?.input_hash === expected) {
    return { outcome: "unchanged" };
  }

  const bytes = await downloadFile(key);
  if (!bytes) throw new Error("case document file is not in storage");

  let text = "";
  try {
    // pdf.js may take the buffer over; the second pass needs the bytes.
    text = await extractPdfText(bytes.slice(0));
  } catch {
    // An unreadable text layer is the same as none: the second pass may
    // still read the page images.
  }
  let result = checkCaseNumber(text, caseNumber);
  if (!result) return { outcome: "skipped", reason: "no_case_number" };
  let engine: Engine = "text_layer";

  if (result.status !== "matched" && config.enabled) {
    const workDir = await mkdtemp(path.join(tmpdir(), "case-check-"));
    try {
      const localPath = path.join(workDir, "document.pdf");
      await writeFile(localPath, new Uint8Array(bytes));
      const pages = await secondPassPages(localPath, config);
      const second = checkCaseNumber(pages.map((page) => page.text).join("\n"), caseNumber);
      if (second && RANK[second.status] > RANK[result.status]) {
        result = second;
        engine = "paddleocr";
      }
    } catch (error) {
      // The text layer's answer stands. A missing install is a setup
      // matter, not this document's; the rest is worth a look.
      if (!(error instanceof OcrError && error.kind === "ocr.unavailable")) {
        console.error("[case-check] second OCR pass failed", {
          kind: error instanceof OcrError ? error.kind : "ocr.failed",
        });
      }
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  const { error } = await db.from("nora_case_document_checks").upsert(
    {
      case_document_id: caseDocumentId,
      case_number_status: result.status,
      case_number_found: result.status === "corrected" ? result.found.slice(0, 80) : null,
      engine,
      input_hash: expected,
      checked_at: new Date().toISOString(),
    },
    { onConflict: "case_document_id" },
  );
  if (error) throw error;
  return { outcome: "checked", status: result.status, engine };
}
