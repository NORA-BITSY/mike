// Documents on a case (docs/cases.md, "Documents").
//
// A case document is filed by one side and is either shared with every side
// or kept to the filing side, the same rule as a record entry. The rule lives
// in backend/migrations/20261210_01_nora_case_documents.sql and is proved by
// src/__tests__/sql/nora-case-documents.isolation.sql. This file:
//
//   * passes every call through the membership gate first;
//   * reads a case's documents only through nora_case_documents_for, and
//     serves a file only after finding it there for the caller;
//   * files through nora_file_case_document, which takes the document out of
//     its uploader's library and hands it to the case;
//   * imports from the caller's Dropbox, one durable job per file.
//   * queues a check of each new filing for the case's own number
//     (cases.checks.ts), and lists the result beside the document.
//
// Two ways in, one rule. An upload goes through the ordinary upload pipeline
// into the person's library (which validates it, OCRs scanned pages and
// indexes its text) and is then filed here by id. A Dropbox import downloads
// the file on the worker, checks it against Dropbox's content hash, stores it
// as a case file directly, OCRs it the same way and files it.

import crypto from "node:crypto";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { convertedPdfKey } from "../../lib/convert";
import { enqueueDbJob } from "../../lib/dbq/enqueue";
import { NonRetryableJobError } from "../../lib/dbq/runner";
import type { DbJob } from "../../lib/dbq/types";
import {
  downloadDropboxFile,
  dropboxAccessToken,
  DropboxError,
  getDropboxMetadata,
  isDropboxId,
} from "../../lib/integrations/dropbox";
import { ocrConfig, ocrPdf } from "../../lib/ocr";
import { measurePdfPages } from "../../lib/pdfText";
import {
  failure,
  internalFailure,
  ok,
  type ServiceResult,
} from "../../lib/serviceResult";
import { storageKey, uploadFileFromPath } from "../../lib/storage";
import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import { createDocumentVersion } from "../documents/documents.service";
import { auditCaseAction } from "./cases.audit";
import {
  DATE_RE,
  isOneOf,
  isRecord,
  mapRefusal,
  requireMembership,
  trimmed,
  type CaseMembership,
} from "./cases.shared";
import { findImportedByDropboxHash, recordDropboxSource } from "./cases.sources";

export const CASE_DOCUMENT_VISIBILITIES = ["shared", "side"] as const;
export type CaseDocumentVisibility = (typeof CASE_DOCUMENT_VISIBILITIES)[number];
export const MAX_CASE_DOCUMENT_TITLE = 300;
/** Files one import request may queue. A folder is imported page by page. */
export const MAX_DROPBOX_IMPORT_FILES = 500;
/** Same ceiling as an upload session file. */
export const MAX_CASE_FILE_BYTES = 100 * 1024 * 1024;
export const DROPBOX_IMPORT_JOB = "case.dropbox_import";
/** Runs after every filing: see cases.checks.ts. */
export const CASE_DOCUMENT_CHECK_JOB = "case.document_check";

const DOCUMENT_NOT_FOUND = "Document not found";

export type CaseDocument = {
  id: string;
  case_id: string;
  side_id: string;
  document_id: string;
  added_by: string | null;
  visibility: CaseDocumentVisibility;
  title: string;
  filed_on: string | null;
  source: "upload" | "dropbox" | "split";
  source_ref: string | null;
  content_sha256: string;
  withdrawn_at: string | null;
  withdrawn_by: string | null;
  created_at: string;
  version_id: string | null;
  filename: string | null;
  file_type: string | null;
  size_bytes: number | null;
  page_count: number | null;
  textless_page_count: number | null;
  /** A searchable (OCR) copy exists beside the file as filed. */
  has_searchable_copy: boolean;
  /** Whether the case's number was found in the file; null until checked. */
  case_number_check: CaseNumberCheckView | null;
};

export type CaseNumberCheckView = {
  status: "matched" | "corrected" | "not_found";
  /** The misreading that was taken for the case number, for "corrected". */
  found: string | null;
  engine: "text_layer" | "paddleocr";
  checked_at: string;
};

type CaseDocumentCheckRow = {
  case_document_id: string;
  case_number_status: CaseNumberCheckView["status"];
  case_number_found: string | null;
  engine: CaseNumberCheckView["engine"];
  checked_at: string;
};

export type CaseDocumentRow = Omit<CaseDocument, "has_searchable_copy" | "case_number_check"> & {
  storage_path: string | null;
  pdf_storage_path: string | null;
};

function toCaseDocument(
  row: CaseDocumentRow,
  check: CaseDocumentCheckRow | undefined,
): CaseDocument {
  const { storage_path, pdf_storage_path, ...rest } = row;
  return {
    ...rest,
    has_searchable_copy:
      !!pdf_storage_path && !!storage_path && pdf_storage_path !== storage_path,
    case_number_check: check
      ? {
          status: check.case_number_status,
          found: check.case_number_found,
          engine: check.engine,
          checked_at: check.checked_at,
        }
      : null,
  };
}

/** The checks beside the documents the reader may see, and no others. */
async function readCaseDocumentChecks(
  db: Db,
  caseId: string,
  userId: string,
): Promise<ServiceResult<CaseDocumentCheckRow[]>> {
  const { data, error } = await db.rpc("nora_case_document_checks_for", {
    p_case_id: caseId,
    p_user_id: userId,
  });
  if (error) return internalFailure(error);
  return ok((data ?? []) as CaseDocumentCheckRow[]);
}

/**
 * Queue the case-number check for a new filing. A filing stands without it,
 * so a failure to queue is logged, not returned.
 */
export async function queueCaseDocumentCheck(
  db: Db,
  input: { caseId: string; userId: string; caseDocumentId: string },
): Promise<void> {
  try {
    await enqueueDbJob(db, {
      kind: CASE_DOCUMENT_CHECK_JOB,
      payload: input,
      dedupeKey: `case-check:${input.caseDocumentId}`,
      maxAttempts: 3,
    });
  } catch (error) {
    console.error("[case-documents] could not queue the case-number check", {
      kind: (error as { kind?: string }).kind ?? "enqueue.failed",
    });
  }
}

export const CASE_SEARCH_INDEX_JOB = "case.search_index";

/**
 * Queue the search index for a new filing (cases.search.ts). Like the
 * case-number check, a filing stands without it: a failure is logged.
 */
export async function queueCaseSearchIndex(
  db: Db,
  input: { caseId: string; caseDocumentId: string },
): Promise<void> {
  try {
    await enqueueDbJob(db, {
      kind: CASE_SEARCH_INDEX_JOB,
      payload: input,
      dedupeKey: `case-search:${input.caseDocumentId}`,
      maxAttempts: 3,
    });
  } catch (error) {
    console.error("[case-documents] could not queue the search index", {
      kind: (error as { kind?: string }).kind ?? "enqueue.failed",
    });
  }
}

export async function readCaseDocuments(
  db: Db,
  caseId: string,
  userId: string,
): Promise<ServiceResult<CaseDocumentRow[]>> {
  const { data, error } = await db.rpc("nora_case_documents_for", {
    p_case_id: caseId,
    p_user_id: userId,
  });
  if (error) return internalFailure(error);
  return ok((data ?? []) as CaseDocumentRow[]);
}

export async function listCaseDocuments(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<{ case: CaseMembership; documents: CaseDocument[] }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const rows = await readCaseDocuments(db, input.caseId, input.userId);
  if (!rows.ok) return rows;
  const checks = await readCaseDocumentChecks(db, input.caseId, input.userId);
  if (!checks.ok) return checks;
  const byDocument = new Map(checks.data.map((check) => [check.case_document_id, check]));
  return ok({
    case: seat.data,
    documents: rows.data.map((row) => toCaseDocument(row, byDocument.get(row.id))),
  });
}

type FilingFields = {
  visibility: CaseDocumentVisibility;
  title: string | null;
  filedOn: string | null;
};

function validateFiling(body: Record<string, unknown>): ServiceResult<FilingFields> {
  if (!isOneOf(CASE_DOCUMENT_VISIBILITIES, body.visibility)) {
    return failure(
      "validation",
      `visibility must be one of: ${CASE_DOCUMENT_VISIBILITIES.join(", ")}.`,
    );
  }
  let title: string | null = null;
  if (body.title !== undefined && body.title !== null) {
    title = trimmed(body.title);
    if (!title || title.length > MAX_CASE_DOCUMENT_TITLE) {
      return failure("validation", `title must be 1 to ${MAX_CASE_DOCUMENT_TITLE} characters.`);
    }
  }
  let filedOn: string | null = null;
  if (body.filed_on !== undefined && body.filed_on !== null) {
    if (
      typeof body.filed_on !== "string" ||
      !DATE_RE.test(body.filed_on) ||
      Number.isNaN(Date.parse(`${body.filed_on}T00:00:00Z`))
    ) {
      return failure("validation", "filed_on must be a date as YYYY-MM-DD.");
    }
    filedOn = body.filed_on;
  }
  return ok({ visibility: body.visibility, title, filedOn });
}

export function titleFromFilename(filename: string): string {
  const base = filename.replace(/\.[A-Za-z0-9]{1,8}$/, "").trim() || filename;
  return base.slice(0, MAX_CASE_DOCUMENT_TITLE);
}

const FILING_REFUSALS = {
  denied: failure("not_found", DOCUMENT_NOT_FOUND),
  conflict: "Your side has already filed this exact file on the case.",
  state: "The document is still being processed, or the case is closed.",
  invalid: "That document cannot be filed on this case.",
};

/**
 * File one of the caller's uploaded documents on the case, under their own
 * side. The document leaves their library: from now on it belongs to the
 * case and is reached only through it.
 */
export async function fileCaseDocument(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ id: string }>> {
  if (!isRecord(input.body)) {
    return failure("validation", "A filing needs a document_id and a visibility.");
  }
  const documentId = input.body.document_id;
  if (typeof documentId !== "string" || !isUuid(documentId)) {
    return failure("validation", "document_id must be one of your uploaded documents.");
  }
  const fields = validateFiling(input.body);
  if (!fields.ok) return fields;

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;

  let title = fields.data.title;
  if (!title) {
    // Default to the file's name. Read through the caller's own library row
    // only: a document that is not theirs yields no title, and the filing
    // below refuses it with the same answer as one that does not exist.
    const { data: doc } = await db
      .from("documents")
      .select("current_version_id")
      .eq("id", documentId)
      .eq("user_id", input.userId)
      .maybeSingle();
    let filename: string | null = null;
    if (doc?.current_version_id) {
      const { data: version } = await db
        .from("document_versions")
        .select("filename")
        .eq("id", doc.current_version_id as string)
        .maybeSingle();
      filename = (version?.filename as string | undefined) ?? null;
    }
    title = filename ? titleFromFilename(filename) : "Untitled document";
  }

  const { data, error } = await db.rpc("nora_file_case_document", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_document_id: documentId,
    p_visibility: fields.data.visibility,
    p_title: title,
    p_filed_on: fields.data.filedOn,
    p_source: "upload",
    p_source_ref: null,
  });
  if (error) {
    // "not on this case" is impossible after the gate except by a race with
    // removal; the case answer and the document answer are both a 404.
    return mapRefusal(error, FILING_REFUSALS);
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.document.filed",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      case_document_id: data as string,
      side_id: seat.data.side_id,
      visibility: fields.data.visibility,
      source: "upload",
    },
  });
  await queueCaseDocumentCheck(db, {
    caseId: input.caseId,
    userId: input.userId,
    caseDocumentId: data as string,
  });
  await queueCaseSearchIndex(db, { caseId: input.caseId, caseDocumentId: data as string });
  return ok({ id: data as string });
}

/** Withdraw a filing of the caller's own side. It stays listed, marked. */
export async function withdrawCaseDocument(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; caseDocumentId: string },
): Promise<ServiceResult<{ id: string }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.caseDocumentId)) return failure("not_found", DOCUMENT_NOT_FOUND);
  const rows = await readCaseDocuments(db, input.caseId, input.userId);
  if (!rows.ok) return rows;
  if (!rows.data.some((row) => row.id === input.caseDocumentId)) {
    return failure("not_found", DOCUMENT_NOT_FOUND);
  }

  const { error } = await db.rpc("nora_withdraw_case_document", {
    p_case_document_id: input.caseDocumentId,
    p_user_id: input.userId,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("forbidden", "Only the side that filed a document can withdraw it."),
      state: "The document is already withdrawn.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.document.withdrawn",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      case_document_id: input.caseDocumentId,
      side_id: seat.data.side_id,
    },
  });
  return ok({ id: input.caseDocumentId });
}

/**
 * Locate a case document's bytes for the caller. `rendition: "searchable"`
 * serves the OCR copy when there is one, and the file as filed otherwise.
 * The route streams the object; nothing here signs a URL that could be
 * passed around.
 */
export async function getCaseDocumentFile(
  db: Db,
  input: {
    userId: string;
    caseId: string;
    caseDocumentId: string;
    rendition: "original" | "searchable";
  },
): Promise<ServiceResult<{ storagePath: string; fileType: string | null; filename: string }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.caseDocumentId)) return failure("not_found", DOCUMENT_NOT_FOUND);
  const rows = await readCaseDocuments(db, input.caseId, input.userId);
  if (!rows.ok) return rows;
  const row = rows.data.find((candidate) => candidate.id === input.caseDocumentId);
  if (!row?.storage_path) return failure("not_found", DOCUMENT_NOT_FOUND);
  const searchable =
    input.rendition === "searchable" &&
    row.file_type === "pdf" &&
    !!row.pdf_storage_path;
  return ok({
    storagePath: searchable ? (row.pdf_storage_path as string) : row.storage_path,
    fileType: searchable ? "pdf" : row.file_type,
    filename: row.filename ?? `${row.title}.pdf`,
  });
}

// ---------------------------------------------------------------------------
// Dropbox import
// ---------------------------------------------------------------------------

export type DropboxImportPayload = {
  caseId: string;
  userId: string;
  fileId: string;
  visibility: CaseDocumentVisibility;
  filedOn: string | null;
};

/**
 * Queue one import job per Dropbox file. The files are named by Dropbox id,
 * never by a path or a shared link. Each job re-checks membership when it
 * runs, so a member removed while an import is queued files nothing.
 */
export async function startCaseDropboxImport(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ queued: number }>> {
  if (!isRecord(input.body)) {
    return failure("validation", "An import needs file_ids and a visibility.");
  }
  const ids = input.body.file_ids;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_DROPBOX_IMPORT_FILES ||
    !ids.every(isDropboxId)
  ) {
    return failure(
      "validation",
      `file_ids must list 1 to ${MAX_DROPBOX_IMPORT_FILES} Dropbox file ids.`,
    );
  }
  const fields = validateFiling(input.body);
  if (!fields.ok) return fields;
  if (fields.data.title) {
    return failure("validation", "An import takes each title from its file name.");
  }
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (seat.data.status !== "active") {
    return failure("conflict", "The case is closed and takes no new documents.");
  }
  try {
    // Fails fast when the caller has no connection, before anything queues.
    await dropboxAccessToken(db, input.userId);
  } catch (error) {
    if (error instanceof DropboxError) return failure("conflict", error.userMessage);
    return internalFailure(error);
  }

  const unique = [...new Set(ids as string[])];
  for (const fileId of unique) {
    const payload: DropboxImportPayload = {
      caseId: input.caseId,
      userId: input.userId,
      fileId,
      visibility: fields.data.visibility,
      filedOn: fields.data.filedOn,
    };
    try {
      await enqueueDbJob(db, {
        kind: DROPBOX_IMPORT_JOB,
        payload,
        // The same file queued twice by one person for one case runs once.
        dedupeKey: `case-dropbox:${input.caseId}:${input.userId}:${fileId}`,
        maxAttempts: 4,
      });
    } catch (error) {
      return internalFailure(error);
    }
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.document.import_started",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      visibility: fields.data.visibility,
      source: "dropbox",
      count: unique.length,
    },
  });
  return ok({ queued: unique.length });
}

export type CaseImportStatus = {
  id: string;
  file_id: string;
  status: "pending" | "running" | "done" | "failed";
  outcome: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
};

/** The caller's own recent imports into this case, newest first. */
export async function listCaseImports(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<{ imports: CaseImportStatus[] }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const { data, error } = await db
    .from("db_jobs")
    .select("id, payload, status, result, last_error, created_at, finished_at")
    .eq("kind", DROPBOX_IMPORT_JOB)
    .eq("payload->>caseId", input.caseId)
    .eq("payload->>userId", input.userId)
    .order("created_at", { ascending: false })
    .limit(MAX_DROPBOX_IMPORT_FILES);
  if (error) return internalFailure(error);
  return ok({
    imports: ((data ?? []) as Array<{
      id: string;
      payload: Record<string, unknown>;
      status: CaseImportStatus["status"];
      result: Record<string, unknown> | null;
      last_error: string | null;
      created_at: string;
      finished_at: string | null;
    }>).map((job) => ({
      id: job.id,
      file_id: String(job.payload.fileId ?? ""),
      status: job.status,
      outcome: typeof job.result?.outcome === "string" ? job.result.outcome : null,
      // last_error is one of the static codes below for a refused file; a
      // crash's message is never shown.
      error:
        job.status === "failed"
          ? IMPORT_ERROR_CODES.has(job.last_error ?? "")
            ? job.last_error
            : "import_failed"
          : null,
      created_at: job.created_at,
      finished_at: job.finished_at,
    })),
  });
}

const IMPORT_ERROR_CODES = new Set([
  "not_on_case",
  "case_closed",
  "not_connected",
  "dropbox_auth_failed",
  "dropbox_not_found",
  "too_large",
  "hash_mismatch",
  "unsupported_type",
  "unreadable_pdf",
]);

/** Only PDFs are filed from Dropbox (the import and its dry run agree). */
export function acceptsCaseFileName(name: string): boolean {
  return /\.pdf$/i.test(name);
}

function refuse(code: string, cause?: unknown): NonRetryableJobError {
  // The person can see and fix these from the import list; nothing to report.
  return new NonRetryableJobError(code, { cause, reportLevel: null });
}

/** A stable document id per job, so a retry reuses its own half-made row. */
function documentIdForJob(jobId: string): string {
  const hex = crypto.createHash("sha256").update(`case-dropbox-import:${jobId}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

async function hasPdfSignature(filePath: string): Promise<boolean> {
  const handle = await open(filePath, "r");
  try {
    const head = Buffer.alloc(1024);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead).includes(Buffer.from("%PDF-"));
  } finally {
    await handle.close();
  }
}

/**
 * Worker: import one Dropbox file into a case. Idempotent: the document id
 * comes from the job id, a retry first clears its own unfiled row, and a
 * file the side already holds is a success with outcome "duplicate".
 */
export async function handleCaseDropboxImport(
  db: Db,
  job: DbJob,
): Promise<Record<string, unknown>> {
  const payload = job.payload as Partial<DropboxImportPayload>;
  const { caseId, userId, fileId } = payload;
  if (
    typeof caseId !== "string" ||
    typeof userId !== "string" ||
    !isUuid(caseId) ||
    !isUuid(userId) ||
    !isDropboxId(fileId) ||
    !isOneOf(CASE_DOCUMENT_VISIBILITIES, payload.visibility)
  ) {
    throw new NonRetryableJobError("invalid_payload");
  }
  const visibility = payload.visibility;
  const filedOn = typeof payload.filedOn === "string" ? payload.filedOn : null;

  const seat = await requireMembership(db, userId, caseId);
  if (!seat.ok) {
    if (seat.kind === "not_found") throw refuse("not_on_case");
    throw new Error("membership check failed");
  }
  if (seat.data.status !== "active") throw refuse("case_closed");

  const documentId = documentIdForJob(job.id);
  const before = await readCaseDocuments(db, caseId, userId);
  if (!before.ok) throw new Error("case documents could not be read");
  const filed = before.data.find((row) => row.document_id === documentId);
  if (filed) return { outcome: "filed", case_document_id: filed.id };
  // A previous attempt that stopped before filing: start over cleanly. The
  // guard allows this delete only for an unfiled row.
  const { error: clearError } = await db
    .from("documents")
    .delete()
    .eq("id", documentId)
    .eq("user_id", userId)
    .eq("library_kind", "case_file");
  if (clearError) throw clearError;

  let accessToken: string;
  try {
    accessToken = await dropboxAccessToken(db, userId);
  } catch (error) {
    if (error instanceof DropboxError) {
      if (error.kind === "dropbox.not_connected") throw refuse("not_connected", error);
      if (error.kind === "dropbox.auth_failed") throw refuse("dropbox_auth_failed", error);
    }
    throw error;
  }

  let meta;
  try {
    meta = await getDropboxMetadata(accessToken, fileId);
  } catch (error) {
    if (error instanceof DropboxError && error.kind === "dropbox.not_found") {
      throw refuse("dropbox_not_found", error);
    }
    if (error instanceof DropboxError && error.kind === "dropbox.auth_failed") {
      throw refuse("dropbox_auth_failed", error);
    }
    throw error;
  }
  if (meta.kind !== "file") throw refuse("dropbox_not_found");
  if (!acceptsCaseFileName(meta.name)) throw refuse("unsupported_type");
  if (meta.size !== null && meta.size > MAX_CASE_FILE_BYTES) throw refuse("too_large");

  // Bytes this side already imported, by Dropbox's own hash: answered
  // without downloading anything (docs/nora-ingest-hygiene.md).
  if (meta.contentHash) {
    const known = await findImportedByDropboxHash(db, caseId, seat.data.side_id, meta.contentHash);
    const live = known.find((id) => before.data.some((row) => row.id === id && !row.withdrawn_at));
    if (live) return { outcome: "duplicate", case_document_id: live, downloaded: false };
  }

  const workDir = await mkdtemp(path.join(tmpdir(), "case-import-"));
  try {
    const localPath = path.join(workDir, "source.pdf");
    let downloaded: { sha256: string; size: number };
    try {
      downloaded = await downloadDropboxFile(accessToken, {
        id: fileId,
        destination: localPath,
        maxBytes: MAX_CASE_FILE_BYTES,
        expectedContentHash: meta.contentHash,
      });
    } catch (error) {
      if (error instanceof DropboxError) {
        if (error.kind === "dropbox.too_large") throw refuse("too_large", error);
        if (error.kind === "dropbox.not_found") throw refuse("dropbox_not_found", error);
        // A mismatch is retried: it is a broken transfer until proved otherwise.
      }
      throw error;
    }
    if (!(await hasPdfSignature(localPath))) throw refuse("unsupported_type");

    // The same bytes already filed by this side: nothing to do.
    const existing = await readCaseDocuments(db, caseId, userId);
    if (!existing.ok) throw new Error("case documents could not be read");
    const duplicate = existing.data.find(
      (row) =>
        row.side_id === seat.data.side_id &&
        row.content_sha256 === downloaded.sha256 &&
        !row.withdrawn_at,
    );
    if (duplicate) {
      // A Dropbox filing from before source hashes were kept: keep it now,
      // so the next import of these bytes skips the download.
      if (duplicate.source === "dropbox" && meta.contentHash) {
        await recordDropboxSource(db, {
          caseDocumentId: duplicate.id,
          caseId,
          sideId: seat.data.side_id,
          contentHash: meta.contentHash,
        });
      }
      return { outcome: "duplicate", case_document_id: duplicate.id };
    }

    const bytes = await readFile(localPath);
    const measured = await measurePdfPages(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    if (!measured) throw refuse("unreadable_pdf");

    const sourcePath = storageKey(userId, documentId, meta.name);
    await uploadFileFromPath(sourcePath, localPath, "application/pdf");

    // Scanned pages get a searchable copy, exactly as an upload would.
    let pdfPath = sourcePath;
    let textlessPageCount: number | null = measured.textlessPageCount;
    const config = ocrConfig();
    if (measured.textlessPageCount > 0 && config.enabled) {
      try {
        const ocrPath = await ocrPdf(localPath, path.join(workDir, "ocr"), config);
        const key = convertedPdfKey(userId, documentId);
        await uploadFileFromPath(key, ocrPath, "application/pdf");
        pdfPath = key;
        const ocrBytes = await readFile(ocrPath);
        const after = await measurePdfPages(
          ocrBytes.buffer.slice(ocrBytes.byteOffset, ocrBytes.byteOffset + ocrBytes.byteLength) as ArrayBuffer,
        );
        textlessPageCount = after?.textlessPageCount ?? textlessPageCount;
      } catch (error) {
        // Filing goes ahead without the copy; the grid shows the pages that
        // still need OCR.
        console.error("[case-import] OCR failed; filing without a searchable copy", {
          kind: (error as { kind?: string }).kind ?? "ocr.failed",
        });
      }
    }

    const { error: insertError } = await db.from("documents").insert({
      id: documentId,
      user_id: userId,
      status: "processing",
      library_kind: "case_file",
    });
    if (insertError) throw insertError;
    const { error: versionError } = await createDocumentVersion(db, {
      document_id: documentId,
      storage_path: sourcePath,
      pdf_storage_path: pdfPath,
      source: "upload",
      version_number: 1,
      filename: meta.name,
      file_type: "pdf",
      size_bytes: downloaded.size,
      page_count: measured.pageCount,
      textless_page_count: textlessPageCount,
      content_sha256: downloaded.sha256,
    });
    if (versionError) throw versionError;
    const { error: readyError } = await db
      .from("documents")
      .update({ status: "ready", updated_at: new Date().toISOString() })
      .eq("id", documentId);
    if (readyError) throw readyError;

    const { data: caseDocumentId, error: fileError } = await db.rpc("nora_file_case_document", {
      p_case_id: caseId,
      p_user_id: userId,
      p_document_id: documentId,
      p_visibility: visibility,
      p_title: titleFromFilename(meta.name),
      p_filed_on: filedOn,
      p_source: "dropbox",
      p_source_ref: fileId,
    });
    if (fileError) {
      // Not filed, so the row is still this job's to remove; a retry would
      // clear it too, but a refusal does not retry.
      const known = { "42501": "not_on_case", "55000": "case_closed" }[fileError.code ?? ""];
      if (known || fileError.code === "23505") {
        await db.from("documents").delete().eq("id", documentId).eq("library_kind", "case_file");
      }
      if (fileError.code === "23505") return { outcome: "duplicate" };
      if (known) throw refuse(known);
      throw fileError;
    }
    await auditCaseAction(db, {
      userId,
      action: "case.document.filed",
      title: seat.data.title,
      detail: {
        case_id: caseId,
        case_document_id: caseDocumentId as string,
        side_id: seat.data.side_id,
        visibility,
        source: "dropbox",
      },
    });
    if (meta.contentHash) {
      await recordDropboxSource(db, {
        caseDocumentId: caseDocumentId as string,
        caseId,
        sideId: seat.data.side_id,
        contentHash: meta.contentHash,
      });
    }
    await queueCaseDocumentCheck(db, {
      caseId,
      userId,
      caseDocumentId: caseDocumentId as string,
    });
    await queueCaseSearchIndex(db, { caseId, caseDocumentId: caseDocumentId as string });
    return { outcome: "filed", case_document_id: caseDocumentId as string };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
