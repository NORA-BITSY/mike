// Phase 5: loading a docket in bulk (docs/phase5-docket-loading.md).
//
// A side files its docket (upload or Dropbox import, phase 1), then asks for
// it to be loaded. One durable job per filed PDF reads its pages, splits a
// bundle into the documents it holds (src/lib/docket), and proposes what
// each document is and which facts it states.
//
// Nothing the loader finds is counted. A part of a bundle is filed as its
// own case document under the same side and visibility (source 'split'),
// because a filing is a fact about the record, not a finding. What a part
// is and what it says are written as the side's private document_type and
// case_fact entries carrying "proposed" (who proposed it, from which page,
// with what confidence). Private entries are shown to their side and never
// counted; a person adopts a proposal, which writes the shared statement
// and withdraws the proposal in one transaction
// (nora_adopt_case_proposal, migration 20261210_07).
//
// The analysis itself is never stored: GET .../analysis computes it from
// the file each time, with the rules only, so reading never sends a page to
// a model. The job uses the boundary model when DOCKET_SPLIT_MODEL is set.

import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { convertedPdfKey } from "../../lib/convert";
import { enqueueDbJob } from "../../lib/dbq/enqueue";
import { NonRetryableJobError } from "../../lib/dbq/runner";
import type { DbJob } from "../../lib/dbq/types";
import {
  analyzeDocket,
  boundaryModelFromEnv,
  type AnalyzedSegment,
  type DocketAnalysis,
  type ProposedFact,
} from "../../lib/docket";
import type { LoadedPack } from "../../lib/jurisdictionPacks";
import { extractPageRange, PdfPagesError } from "../../lib/pdfPages";
import { extractPdfPageTexts, measurePdfPages } from "../../lib/pdfText";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import { downloadFile, storageKey, uploadFileFromPath } from "../../lib/storage";
import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import { createDocumentVersion } from "../documents/documents.service";
import { auditCaseAction } from "./cases.audit";
import { queueCaseDocumentCheck, queueCaseSearchIndex, readCaseDocuments, type CaseDocumentRow } from "./cases.documents";
import { factValueOf, seatWithPack, typeCollections } from "./cases.manifest";
import { isRecord, mapRefusal, type CaseMembership } from "./cases.shared";

export const DOCKET_LOAD_JOB = "case.docket_load";
/** Documents one load request may queue. */
export const MAX_DOCKET_LOAD_DOCUMENTS = 500;
/** A bundle split into more parts than this is left whole: it is not a docket. */
export const MAX_SPLIT_PARTS = 200;

const DOCUMENT_NOT_FOUND = "Document not found";

// ---------------------------------------------------------------------------
// Reading a document's pages
// ---------------------------------------------------------------------------

type PdfSource = { bytes: Buffer; searchable: Buffer | null };

export async function readPdf(row: Pick<CaseDocumentRow, "storage_path" | "pdf_storage_path">): Promise<PdfSource | null> {
  if (!row.storage_path) return null;
  const original = await downloadFile(row.storage_path);
  if (!original) return null;
  const searchable =
    row.pdf_storage_path && row.pdf_storage_path !== row.storage_path
      ? await downloadFile(row.pdf_storage_path)
      : null;
  return { bytes: Buffer.from(original), searchable: searchable ? Buffer.from(searchable) : null };
}

function arrayBufferOf(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/** Page texts from the searchable copy when there is one. */
export async function pageTexts(source: PdfSource): Promise<string[] | null> {
  return extractPdfPageTexts(arrayBufferOf(source.searchable ?? source.bytes));
}

// ---------------------------------------------------------------------------
// The analysis, as the API shows it
// ---------------------------------------------------------------------------

export type SegmentView = {
  first_page: number;
  last_page: number;
  boundary: { reason: string; decided_by: string; confidence: number };
  document_type_id: string | null;
  document_type_title: string | null;
  confidence: number;
  method: "form" | "title" | "none";
  form_number: string | null;
  alternatives: string[];
  genre: string;
  court_order: boolean;
  signed: boolean | null;
  /** The loader would propose this type (a signed order, or not an order). */
  proposable: boolean;
  item_key: string | null;
  filed_on: string | null;
  facts: Array<{
    fact: string;
    collection: string | null;
    item_key: string | null;
    value: unknown;
    page: number;
    quote: string;
    extractor: string;
    confidence: number;
  }>;
};

export type DocumentAnalysisView = {
  case_document_id: string;
  page_count: number;
  pack_id: string;
  segments: SegmentView[];
  /** Page pairs no rule could decide; a model decides them only in a load. */
  undecided_pairs: number;
};

function proposable(seg: AnalyzedSegment): boolean {
  const c = seg.classification;
  return c.documentTypeId !== null && !(c.courtOrder && !c.signed);
}

function segmentView(loaded: LoadedPack, seg: AnalyzedSegment): SegmentView {
  const c = seg.classification;
  const type = c.documentTypeId ? loaded.pack.documents.find((d) => d.id === c.documentTypeId) : null;
  return {
    first_page: seg.firstPage + 1,
    last_page: seg.lastPage + 1,
    boundary: { reason: seg.reason, decided_by: seg.decidedBy, confidence: seg.confidence },
    document_type_id: c.documentTypeId,
    document_type_title: type?.title ?? null,
    confidence: c.confidence,
    method: c.method,
    form_number: c.formNumber,
    alternatives: c.alternatives,
    genre: c.genre,
    court_order: c.courtOrder,
    signed: c.signed,
    proposable: proposable(seg),
    item_key: seg.itemKey,
    filed_on: seg.filedOn,
    facts: seg.facts.map((f) => ({
      fact: f.fact,
      collection: f.collection ?? null,
      item_key: f.itemKey ?? null,
      value: f.value,
      page: f.page + 1,
      quote: f.quote,
      extractor: f.extractor,
      confidence: f.confidence,
    })),
  };
}

/**
 * What the loader would find in one filed document, computed now and not
 * stored. Rules only: reading an analysis never sends a page anywhere.
 */
export async function analyzeCaseDocument(
  db: Db,
  input: { userId: string; caseId: string; caseDocumentId: string },
): Promise<ServiceResult<DocumentAnalysisView>> {
  if (!isUuid(input.caseDocumentId)) return failure("not_found", DOCUMENT_NOT_FOUND);
  const seated = await seatWithPack(db, input.userId, input.caseId);
  if (!seated.ok) return seated;
  const rows = await readCaseDocuments(db, input.caseId, input.userId);
  if (!rows.ok) return rows;
  const row = rows.data.find((r) => r.id === input.caseDocumentId.toLowerCase());
  if (!row) return failure("not_found", DOCUMENT_NOT_FOUND);
  if (row.file_type !== "pdf") return failure("validation", "Only a PDF can be analysed.");
  const source = await readPdf(row);
  if (!source) return internalFailure(new Error("case document file is not in storage"));
  const texts = await pageTexts(source);
  if (!texts) return failure("validation", "The PDF could not be read.");
  const analysis = await analyzeDocket(seated.data.loaded.pack, texts);
  return ok({
    case_document_id: row.id,
    page_count: analysis.pageCount,
    pack_id: seated.data.loaded.pack.id,
    segments: analysis.segments.map((seg) => segmentView(seated.data.loaded, seg)),
    undecided_pairs: analysis.undecided,
  });
}

// ---------------------------------------------------------------------------
// Starting a load, and its progress
// ---------------------------------------------------------------------------

export type DocketLoadPayload = { caseId: string; userId: string; caseDocumentId: string };

/**
 * Queue one load job per PDF the caller's side filed: the ones named in
 * case_document_ids, or every live one. Parts the loader filed are loaded
 * when they are made, and are not queued again.
 */
export async function startCaseDocketLoad(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ queued: number }>> {
  const body = isRecord(input.body) ? input.body : {};
  const named = body.case_document_ids;
  if (
    named !== undefined &&
    (!Array.isArray(named) ||
      named.length === 0 ||
      named.length > MAX_DOCKET_LOAD_DOCUMENTS ||
      !named.every((id) => typeof id === "string" && isUuid(id)))
  ) {
    return failure("validation", `case_document_ids must list 1 to ${MAX_DOCKET_LOAD_DOCUMENTS} case documents.`);
  }
  const seated = await seatWithPack(db, input.userId, input.caseId);
  if (!seated.ok) return seated;
  const seat = seated.data.seat;
  if (seat.status !== "active") return failure("conflict", "The case is closed.");
  const rows = await readCaseDocuments(db, input.caseId, input.userId);
  if (!rows.ok) return rows;
  const own = rows.data.filter(
    (r) => r.side_id === seat.side_id && !r.withdrawn_at && r.file_type === "pdf",
  );
  let targets: CaseDocumentRow[];
  if (named) {
    const wanted = new Set((named as string[]).map((id) => id.toLowerCase()));
    targets = own.filter((r) => wanted.has(r.id));
    if (targets.length !== wanted.size) {
      return failure("validation", "Each document must be a live PDF your side filed on this case.");
    }
  } else {
    targets = own.filter((r) => r.source !== "split").slice(0, MAX_DOCKET_LOAD_DOCUMENTS);
  }
  for (const row of targets) {
    const payload: DocketLoadPayload = { caseId: input.caseId, userId: input.userId, caseDocumentId: row.id };
    try {
      await enqueueDbJob(db, {
        kind: DOCKET_LOAD_JOB,
        payload,
        dedupeKey: `case-docket:${input.caseId}:${row.id}`,
        maxAttempts: 3,
      });
    } catch (error) {
      return internalFailure(error);
    }
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.docket.load_started",
    title: seat.title,
    detail: { case_id: input.caseId, side_id: seat.side_id, count: targets.length },
  });
  return ok({ queued: targets.length });
}

export type DocketLoadStatus = {
  id: string;
  case_document_id: string;
  status: "pending" | "running" | "done" | "failed";
  outcome: string | null;
  summary: Record<string, number> | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
};

const LOAD_ERROR_CODES = new Set(["not_on_case", "case_closed", "no_pack", "not_found", "not_pdf", "unreadable_pdf"]);
const SUMMARY_KEYS = [
  "pages",
  "segments",
  "parts_filed",
  "types_proposed",
  "facts_proposed",
  "already_on_record",
  "unsigned_orders",
  "unclassified",
  "undecided_pairs",
  "model_decided",
] as const;

/** The caller's own recent loads on this case, newest first. */
export async function listCaseDocketLoads(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<{ loads: DocketLoadStatus[] }>> {
  const seated = await seatWithPack(db, input.userId, input.caseId);
  if (!seated.ok) return seated;
  const { data, error } = await db
    .from("db_jobs")
    .select("id, payload, status, result, last_error, created_at, finished_at")
    .eq("kind", DOCKET_LOAD_JOB)
    .eq("payload->>caseId", input.caseId)
    .eq("payload->>userId", input.userId)
    .order("created_at", { ascending: false })
    .limit(MAX_DOCKET_LOAD_DOCUMENTS);
  if (error) return internalFailure(error);
  return ok({
    loads: ((data ?? []) as Array<{
      id: string;
      payload: Record<string, unknown>;
      status: DocketLoadStatus["status"];
      result: Record<string, unknown> | null;
      last_error: string | null;
      created_at: string;
      finished_at: string | null;
    }>).map((job) => {
      const summary: Record<string, number> = {};
      for (const key of SUMMARY_KEYS) {
        const v = job.result?.[key];
        if (typeof v === "number") summary[key] = v;
      }
      return {
        id: job.id,
        case_document_id: String(job.payload.caseDocumentId ?? ""),
        status: job.status,
        outcome: typeof job.result?.outcome === "string" ? job.result.outcome : null,
        summary: Object.keys(summary).length ? summary : null,
        error:
          job.status === "failed"
            ? LOAD_ERROR_CODES.has(job.last_error ?? "")
              ? job.last_error
              : "load_failed"
            : null,
        created_at: job.created_at,
        finished_at: job.finished_at,
      };
    }),
  });
}

// ---------------------------------------------------------------------------
// Open proposals
// ---------------------------------------------------------------------------

export type CaseProposal = {
  entry_id: string;
  kind: "case_fact" | "document_type";
  /** The statement as it would read once adopted. */
  text: string;
  case_document_id: string;
  document_title: string | null;
  /** Page of that document the value was read from (facts). */
  page: number | null;
  quote: string | null;
  fact: string | null;
  collection: string | null;
  item_key: string | null;
  value: unknown;
  document_type_id: string | null;
  confidence: number | null;
  /** extractor id (facts) or classification method (types). */
  method: string | null;
  created_at: string;
};

/**
 * The caller's side's open proposals: private, not withdrawn, not adopted.
 * Read through the same reader-scoped function as the record, so another
 * side's proposals are never in it.
 */
export async function listCaseProposals(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<{ proposals: CaseProposal[] }>> {
  const seated = await seatWithPack(db, input.userId, input.caseId);
  if (!seated.ok) return seated;
  const { data, error } = await db.rpc("nora_case_entries_for", { p_case_id: input.caseId, p_user_id: input.userId });
  if (error) return internalFailure(error);
  const entries = (data ?? []) as Array<SideEntry & { created_at: string; supersedes_id: string | null }>;
  const rows = await readCaseDocuments(db, input.caseId, input.userId);
  if (!rows.ok) return rows;
  const titles = new Map(rows.data.map((r) => [r.id, r.title]));
  const superseded = new Set(entries.map((e) => e.supersedes_id).filter(Boolean));
  const proposals = entries
    .filter(
      (e) =>
        e.side_id === seated.data.seat.side_id &&
        !e.withdrawn_at &&
        !superseded.has(e.id) &&
        isRecord(e.body.proposed) &&
        (e.kind === "case_fact" || e.kind === "document_type"),
    )
    .map((e): CaseProposal => {
      const proposed = e.body.proposed as Record<string, unknown>;
      const evidence = Array.isArray(e.body.evidence) ? (e.body.evidence[0] as Record<string, unknown> | undefined) : undefined;
      const docId = String(proposed.case_document_id ?? e.body.case_document_id ?? "");
      return {
        entry_id: e.id,
        kind: e.kind as CaseProposal["kind"],
        text: typeof e.body.text === "string" ? e.body.text : "",
        case_document_id: docId,
        document_title: titles.get(docId) ?? null,
        page: typeof evidence?.page === "number" ? evidence.page : null,
        quote: typeof evidence?.note === "string" ? evidence.note : null,
        fact: typeof e.body.fact === "string" ? e.body.fact : null,
        collection: typeof e.body.collection === "string" ? e.body.collection : null,
        item_key: typeof e.body.item_key === "string" ? e.body.item_key : null,
        value: e.body.value ?? null,
        document_type_id: typeof e.body.document_type_id === "string" ? e.body.document_type_id : null,
        confidence: typeof proposed.confidence === "number" ? proposed.confidence : null,
        method:
          typeof proposed.extractor === "string"
            ? proposed.extractor
            : typeof proposed.method === "string"
              ? proposed.method
              : null,
        created_at: e.created_at,
      };
    });
  return ok({ proposals });
}

// ---------------------------------------------------------------------------
// Adopting a proposal
// ---------------------------------------------------------------------------

/** Make a proposal the side's shared statement. */
export async function adoptCaseProposal(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; entryId: string },
): Promise<ServiceResult<{ entry_id: string }>> {
  if (!isUuid(input.entryId)) return failure("not_found", "Proposal not found");
  const seated = await seatWithPack(db, input.userId, input.caseId);
  if (!seated.ok) return seated;
  // The proposal must be on this case: the function checks the side, this
  // keeps one case's URL from adopting another's entry.
  const { data: entry, error: readError } = await db
    .from("nora_case_entries")
    .select("id, case_id, kind")
    .eq("id", input.entryId.toLowerCase())
    .eq("case_id", input.caseId)
    .maybeSingle();
  if (readError) return internalFailure(readError);
  if (!entry) return failure("not_found", "Proposal not found");
  const { data, error } = await db.rpc("nora_adopt_case_proposal", {
    p_entry_id: input.entryId.toLowerCase(),
    p_user_id: input.userId,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", "Proposal not found"),
      conflict: "That proposal has already been adopted or withdrawn.",
      state: "That proposal has already been adopted or withdrawn, or the case is closed.",
      invalid:
        "That cannot be shared as it is: it is not a proposal, or it cites a document only your side can see.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.proposal.adopted",
    title: seated.data.seat.title,
    detail: {
      case_id: input.caseId,
      side_id: seated.data.seat.side_id,
      proposal_entry_id: input.entryId.toLowerCase(),
      entry_id: data as string,
      kind: entry.kind as string,
    },
  });
  return ok({ entry_id: data as string });
}

// ---------------------------------------------------------------------------
// The load job
// ---------------------------------------------------------------------------

function refuse(code: string, cause?: unknown): NonRetryableJobError {
  return new NonRetryableJobError(code, { cause, reportLevel: null });
}

/** A stable id from a name, so a retry or a second load reuses its own part. */
function uuidFrom(name: string): string {
  const hex = crypto.createHash("sha256").update(name).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

type SideEntry = {
  id: string;
  side_id: string;
  kind: string;
  visibility: string;
  body: Record<string, unknown>;
  withdrawn_at: string | null;
};

/** What the side already says, so a second load proposes nothing twice. */
type OnRecord = { typedDocuments: Set<string>; facts: Set<string> };

function factKey(fact: string, collection: string | null | undefined, itemKey: string | null | undefined, value: unknown): string {
  return JSON.stringify([fact, collection ?? null, itemKey ?? null, value]);
}

async function readOnRecord(db: Db, caseId: string, userId: string, sideId: string): Promise<OnRecord> {
  const { data, error } = await db.rpc("nora_case_entries_for", { p_case_id: caseId, p_user_id: userId });
  if (error) throw error;
  const out: OnRecord = { typedDocuments: new Set(), facts: new Set() };
  for (const e of (data ?? []) as SideEntry[]) {
    if (e.side_id !== sideId || e.withdrawn_at) continue;
    if (e.kind === "document_type" && typeof e.body.case_document_id === "string") {
      out.typedDocuments.add(e.body.case_document_id);
    }
    if (e.kind === "case_fact" && typeof e.body.fact === "string") {
      out.facts.add(
        factKey(e.body.fact, e.body.collection as string | undefined, e.body.item_key as string | undefined, e.body.value),
      );
    }
  }
  return out;
}

type Target = { caseDocumentId: string; segment: AnalyzedSegment };

type Tally = {
  parts_filed: number;
  types_proposed: number;
  facts_proposed: number;
  already_on_record: number;
  unsigned_orders: number;
  unclassified: number;
};

/** File one part of a bundle as its own case document. Idempotent. */
async function fileSplitPart(
  db: Db,
  ctx: {
    seat: CaseMembership;
    userId: string;
    caseId: string;
    parent: CaseDocumentRow;
    known: CaseDocumentRow[];
    workDir: string;
    originalPath: string;
    searchablePath: string | null;
  },
  seg: AnalyzedSegment,
  index: number,
): Promise<string | null> {
  const first = seg.firstPage + 1;
  const last = seg.lastPage + 1;
  const sourceRef = `${ctx.parent.id}#pages=${first}-${last}`;
  const existing = ctx.known.find((r) => r.source === "split" && r.source_ref === sourceRef && !r.withdrawn_at);
  if (existing) return existing.id;

  const documentId = uuidFrom(`case-docket-split:${sourceRef}`);
  const filed = ctx.known.find((r) => r.document_id === documentId);
  if (filed) return filed.id;
  // A previous attempt that stopped before filing: start over cleanly.
  const { error: clearError } = await db
    .from("documents")
    .delete()
    .eq("id", documentId)
    .eq("user_id", ctx.userId)
    .eq("library_kind", "case_file");
  if (clearError) throw clearError;

  const partPath = path.join(ctx.workDir, `part-${index}.pdf`);
  await extractPageRange(ctx.originalPath, partPath, first, last);
  const bytes = await readFile(partPath);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const duplicate = ctx.known.find(
    (r) => r.side_id === ctx.seat.side_id && r.content_sha256 === sha256 && !r.withdrawn_at,
  );
  if (duplicate) return duplicate.id;
  const measured = await measurePdfPages(arrayBufferOf(bytes));
  if (!measured) return null;

  const baseName = (ctx.parent.filename ?? ctx.parent.title).replace(/\.pdf$/i, "");
  const filename = `${baseName} (pages ${first}-${last}).pdf`;
  const sourceKey = storageKey(ctx.userId, documentId, filename);
  await uploadFileFromPath(sourceKey, partPath, "application/pdf");
  let pdfKey = sourceKey;
  let textless = measured.textlessPageCount;
  if (ctx.searchablePath) {
    const searchablePart = path.join(ctx.workDir, `part-${index}-ocr.pdf`);
    await extractPageRange(ctx.searchablePath, searchablePart, first, last);
    pdfKey = convertedPdfKey(ctx.userId, documentId);
    await uploadFileFromPath(pdfKey, searchablePart, "application/pdf");
    const after = await measurePdfPages(arrayBufferOf(await readFile(searchablePart)));
    textless = after?.textlessPageCount ?? textless;
  }

  const { error: insertError } = await db.from("documents").insert({
    id: documentId,
    user_id: ctx.userId,
    status: "processing",
    library_kind: "case_file",
  });
  if (insertError) throw insertError;
  const { error: versionError } = await createDocumentVersion(db, {
    document_id: documentId,
    storage_path: sourceKey,
    pdf_storage_path: pdfKey,
    source: "upload",
    version_number: 1,
    filename,
    file_type: "pdf",
    size_bytes: bytes.byteLength,
    page_count: measured.pageCount,
    textless_page_count: textless,
    content_sha256: sha256,
  });
  if (versionError) throw versionError;
  const { error: readyError } = await db
    .from("documents")
    .update({ status: "ready", updated_at: new Date().toISOString() })
    .eq("id", documentId);
  if (readyError) throw readyError;

  const title = `${ctx.parent.title} (pages ${first}-${last})`.slice(0, 300);
  const { data: caseDocumentId, error: fileError } = await db.rpc("nora_file_case_document", {
    p_case_id: ctx.caseId,
    p_user_id: ctx.userId,
    p_document_id: documentId,
    p_visibility: ctx.parent.visibility,
    p_title: title,
    p_filed_on: seg.filedOn ?? ctx.parent.filed_on,
    p_source: "split",
    p_source_ref: sourceRef,
  });
  if (fileError) {
    await db.from("documents").delete().eq("id", documentId).eq("library_kind", "case_file");
    if (fileError.code === "23505") return null;
    const known = { "42501": "not_on_case", "55000": "case_closed" }[fileError.code ?? ""];
    if (known) throw refuse(known);
    throw fileError;
  }
  await queueCaseDocumentCheck(db, { caseId: ctx.caseId, userId: ctx.userId, caseDocumentId: caseDocumentId as string });
  await queueCaseSearchIndex(db, { caseId: ctx.caseId, caseDocumentId: caseDocumentId as string });
  return caseDocumentId as string;
}

function provenance(target: Target, jobId: string, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    by: "docket_load",
    case_document_id: target.caseDocumentId,
    job_id: jobId,
    ...extra,
  };
}

async function proposeType(
  db: Db,
  ctx: { userId: string; loaded: LoadedPack; perItem: Map<string, string>; onRecord: OnRecord; jobId: string },
  target: Target,
  tally: Tally,
): Promise<void> {
  const c = target.segment.classification;
  if (!c.documentTypeId) {
    tally.unclassified++;
    return;
  }
  if (c.courtOrder && !c.signed) {
    tally.unsigned_orders++;
    return;
  }
  if (ctx.onRecord.typedDocuments.has(target.caseDocumentId)) {
    tally.already_on_record++;
    return;
  }
  const type = ctx.loaded.pack.documents.find((d) => d.id === c.documentTypeId);
  if (!type) return;
  const perItem = ctx.perItem.has(type.id);
  const instance = perItem ? target.segment.itemKey : "";
  if (perItem && !instance) {
    tally.unclassified++;
    return;
  }
  const { error } = await db.rpc("nora_classify_case_document", {
    p_case_document_id: target.caseDocumentId,
    p_user_id: ctx.userId,
    p_visibility: "side",
    p_pack_id: ctx.loaded.pack.id,
    p_document_type_id: type.id,
    p_instance_key: instance ?? "",
    p_body: {
      text: `${type.title}${type.forms.length ? ` (${type.forms.map((f) => f.number).join(", ")})` : ""}`,
      proposed: provenance(target, ctx.jobId, {
        method: c.method,
        confidence: c.confidence,
        ...(c.formNumber ? { form_number: c.formNumber } : {}),
        ...(c.heading ? { heading: c.heading.slice(0, 200) } : {}),
        ...(c.alternatives.length ? { alternatives: c.alternatives } : {}),
      }),
    },
    p_supersedes_id: null,
  });
  if (error) throw error;
  ctx.onRecord.typedDocuments.add(target.caseDocumentId);
  tally.types_proposed++;
}

async function proposeFact(
  db: Db,
  ctx: { caseId: string; userId: string; loaded: LoadedPack; onRecord: OnRecord; jobId: string },
  target: Target,
  f: ProposedFact,
  tally: Tally,
): Promise<void> {
  const { pack } = ctx.loaded;
  const def = f.collection
    ? pack.collections[f.collection]?.fields.find((d) => d.id === f.fact)
    : pack.facts.find((d) => d.id === f.fact);
  if (!def) return;
  const checked = factValueOf(def, f.value);
  if (!checked.ok) return;
  const key = factKey(f.fact, f.collection, f.itemKey, checked.value);
  if (ctx.onRecord.facts.has(key)) {
    tally.already_on_record++;
    return;
  }
  const body: Record<string, unknown> = {
    text: `${def.title}: ${Array.isArray(checked.value) ? checked.value.join(", ") : String(checked.value)}`,
    pack_id: pack.id,
    fact: f.fact,
    value: checked.value,
    evidence: [
      {
        case_document_id: target.caseDocumentId,
        page: f.page - target.segment.firstPage + 1,
        note: f.quote.slice(0, 500),
      },
    ],
    proposed: provenance(target, ctx.jobId, { extractor: f.extractor, confidence: f.confidence }),
  };
  if (f.collection) {
    body.collection = f.collection;
    body.item_key = f.itemKey;
  }
  const { error } = await db.rpc("nora_add_case_statement", {
    p_case_id: ctx.caseId,
    p_user_id: ctx.userId,
    p_visibility: "side",
    p_kind: "case_fact",
    p_body: body,
    p_supersedes_id: null,
  });
  if (error) throw error;
  ctx.onRecord.facts.add(key);
  tally.facts_proposed++;
}

/**
 * Worker: load one filed PDF. Re-runnable: a part already filed is reused,
 * and nothing the side already says (proposed or stated) is proposed again.
 */
export async function handleCaseDocketLoad(db: Db, job: DbJob): Promise<Record<string, unknown>> {
  const payload = job.payload as Partial<DocketLoadPayload>;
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
  const seated = await seatWithPack(db, userId, caseId);
  if (!seated.ok) {
    if (seated.kind === "not_found") throw refuse("not_on_case");
    if (seated.kind === "conflict") throw refuse("no_pack");
    throw new Error("membership check failed");
  }
  const { seat, loaded } = seated.data;
  if (seat.status !== "active") throw refuse("case_closed");

  const rows = await readCaseDocuments(db, caseId, userId);
  if (!rows.ok) throw new Error("case documents could not be read");
  const row = rows.data.find((r) => r.id === caseDocumentId && r.side_id === seat.side_id && !r.withdrawn_at);
  if (!row) throw refuse("not_found");
  if (row.file_type !== "pdf") throw refuse("not_pdf");

  const source = await readPdf(row);
  if (!source) throw new Error("case document file is not in storage");
  const texts = await pageTexts(source);
  if (!texts) throw refuse("unreadable_pdf");
  const analysis: DocketAnalysis = await analyzeDocket(loaded.pack, texts, { model: boundaryModelFromEnv() });

  const tally: Tally = {
    parts_filed: 0,
    types_proposed: 0,
    facts_proposed: 0,
    already_on_record: 0,
    unsigned_orders: 0,
    unclassified: 0,
  };
  let targets: Target[] = [];
  let outcome = "loaded";
  if (analysis.segments.length === 1 || row.source === "split") {
    // A part is never split again: it was cut where the loader decided.
    targets = [{ caseDocumentId: row.id, segment: { ...analysis.segments[0], lastPage: texts.length - 1 } }];
  } else if (analysis.segments.length > MAX_SPLIT_PARTS) {
    outcome = "too_many_parts";
  } else {
    const workDir = await mkdtemp(path.join(tmpdir(), "case-docket-"));
    try {
      const originalPath = path.join(workDir, "bundle.pdf");
      await writeFile(originalPath, new Uint8Array(source.bytes));
      let searchablePath: string | null = null;
      if (source.searchable) {
        searchablePath = path.join(workDir, "bundle-ocr.pdf");
        await writeFile(searchablePath, new Uint8Array(source.searchable));
      }
      const before = new Set(rows.data.map((r) => r.id));
      for (const [index, seg] of analysis.segments.entries()) {
        let partId: string | null;
        try {
          partId = await fileSplitPart(
            db,
            { seat, userId, caseId, parent: row, known: rows.data, workDir, originalPath, searchablePath },
            seg,
            index,
          );
        } catch (error) {
          if (error instanceof PdfPagesError && error.kind === "pdf_pages.unavailable") {
            // No tool to cut pages with: say so, and propose nothing for a
            // bundle that would be typed as a whole by mistake.
            outcome = "split_unavailable";
            targets = [];
            break;
          }
          throw error;
        }
        if (!partId) continue;
        if (!before.has(partId)) tally.parts_filed++;
        targets.push({ caseDocumentId: partId, segment: seg });
      }
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  const onRecord = await readOnRecord(db, caseId, userId, seat.side_id);
  const perItem = typeCollections(loaded);
  for (const target of targets) {
    await proposeType(db, { userId, loaded, perItem, onRecord, jobId: job.id }, target, tally);
    if (proposable(target.segment)) {
      for (const f of target.segment.facts) {
        await proposeFact(db, { caseId, userId, loaded, onRecord, jobId: job.id }, target, f, tally);
      }
    }
  }

  const summary = {
    outcome,
    pages: analysis.pageCount,
    segments: analysis.segments.length,
    ...tally,
    undecided_pairs: analysis.undecided,
    model_decided: analysis.modelDecided,
  };
  await auditCaseAction(db, {
    userId,
    action: "case.docket.loaded",
    title: seat.title,
    detail: {
      case_id: caseId,
      side_id: seat.side_id,
      case_document_id: row.id,
      outcome,
      counts: {
        pages: analysis.pageCount,
        segments: analysis.segments.length,
        ...tally,
        undecided_pairs: analysis.undecided,
        model_decided: analysis.modelDecided,
      },
    },
  });
  return summary;
}
