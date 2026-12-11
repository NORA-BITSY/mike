// Quote-checked enrichment of a case's documents, and the per-case JSONL
// export (docs/nora-case-enrichment.md).
//
// Enrichment: after a document is indexed for search, a durable job
// (case.enrich) reads its passages and records findings: people, courts,
// dates, case numbers, citations, statutes, the document's type, and, only
// when the model pass is on, key facts. Every finding carries its document,
// page and exact quote. lib/enrichment/verify.ts drops any finding whose
// quote is not in its passage, and the database refuses one again.
//
// Reading: a reader sees findings only on documents they may see (the
// search rule). The export keeps to shared documents, whichever side filed
// them. The caller's own side's private documents go in only when they opt
// in at export time (includeOwnPrivate); the file then says so in its
// sealed manifest. Another side's private documents never go in.

import { enqueueDbJob } from "../../lib/dbq/enqueue";
import { NonRetryableJobError } from "../../lib/dbq/runner";
import type { DbJob } from "../../lib/dbq/types";
import { buildCaseExportJsonl, type ExportDocument, type ExportItem, type ExportPassage } from "../../lib/enrichment/export";
import { enrichmentModelChain, modelCandidates } from "../../lib/enrichment/model";
import { RULES_VERSION, ruleCandidates } from "../../lib/enrichment/rules";
import { isEnrichmentKind, type EnrichmentKind, type SourcePassage } from "../../lib/enrichment/types";
import { verifyCandidates, type Verified } from "../../lib/enrichment/verify";
import { inputHash } from "../../lib/ingest/inputHash";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import { auditCaseAction } from "./cases.audit";
import { requireMembership } from "./cases.shared";

export const CASE_ENRICH_JOB = "case.enrich";
/** Bump when the model prompt changes, so documents are enriched again. */
export const MODEL_PASS_VERSION = "model-findings-v1";

export type CaseEnrichPayload = { caseId: string; caseDocumentId: string; force?: boolean };

export async function queueCaseEnrichment(
  db: Db,
  input: { caseId: string; caseDocumentId: string; force?: boolean },
): Promise<void> {
  try {
    await enqueueDbJob(db, {
      kind: CASE_ENRICH_JOB,
      payload: input,
      dedupeKey: `case-enrich:${input.caseDocumentId}`,
      maxAttempts: 3,
    });
  } catch (error) {
    console.error("[case-enrichment] could not queue enrichment", {
      kind: (error as { kind?: string }).kind ?? "enqueue.failed",
    });
  }
}

async function readPassages(db: Db, caseDocumentId: string): Promise<SourcePassage[]> {
  const { data, error } = await db
    .from("nora_case_document_passages")
    .select("id, page_start, passage_index, body")
    .eq("case_document_id", caseDocumentId)
    .order("passage_index", { ascending: true })
    .limit(20_000);
  if (error) throw error;
  return ((data ?? []) as Array<{ id: number; page_start: number; body: string }>).map((p) => ({
    id: Number(p.id),
    page: p.page_start,
    body: p.body,
  }));
}

async function writePass(
  db: Db,
  doc: { id: string; content_sha256: string },
  source: "rules" | "model",
  version: string,
  model: string | null,
  verified: Verified,
): Promise<number> {
  const { data, error } = await db.rpc("nora_replace_case_document_enrichment", {
    p_case_document_id: doc.id,
    p_source: source,
    p_content_sha256: doc.content_sha256,
    p_version: version,
    p_model: model,
    p_rejected: verified.rejected,
    p_items: verified.accepted.map((c) => ({
      passage_id: c.passageId,
      kind: c.kind,
      value: c.value,
      detail: c.detail ?? {},
      quote: c.quote,
      quote_start: c.quoteStart,
      method: c.method,
    })),
  });
  if (error) throw error;
  return (data as number | null) ?? 0;
}

/** Everything that decides one enrichment pass: the passages and the rules or prompt version. */
export function enrichmentInputHash(
  source: "rules" | "model",
  contentSha256: string,
  passagesKey: string,
  version: string,
): string {
  return inputHash(source === "rules" ? "enrichment_rules" : "enrichment_model", version, {
    content_sha256: contentSha256,
    passages: passagesKey,
  });
}

async function markPassCurrent(db: Db, caseDocumentId: string, source: "rules" | "model", hash: string): Promise<void> {
  const { error } = await db
    .from("nora_case_document_enrichment_index")
    .update({ input_hash: hash })
    .eq("case_document_id", caseDocumentId)
    .eq("source", source);
  if (error) throw error;
}

/**
 * Worker: enrich one document from its current passages. Each pass is
 * skipped when it already ran on the same bytes with the same rules or
 * prompt. Re-runnable; never changes the record.
 */
export async function handleCaseEnrich(db: Db, job: DbJob): Promise<Record<string, unknown>> {
  const payload = job.payload as Partial<CaseEnrichPayload>;
  if (typeof payload.caseDocumentId !== "string" || !isUuid(payload.caseDocumentId)) {
    throw new NonRetryableJobError("invalid_payload");
  }
  const { data: doc, error } = await db
    .from("nora_case_documents")
    .select("id, case_id, content_sha256, withdrawn_at")
    .eq("id", payload.caseDocumentId)
    .maybeSingle();
  if (error) throw error;
  if (!doc) return { outcome: "not_found" };
  if (doc.withdrawn_at) return { outcome: "withdrawn" };

  const { data: idx, error: idxError } = await db
    .from("nora_case_document_enrichment_index")
    .select("source, input_hash")
    .eq("case_document_id", doc.id);
  if (idxError) throw idxError;
  // The passages are this stage's input: their own input hash names them.
  const { data: searchIdx, error: searchError } = await db
    .from("nora_case_document_search_index")
    .select("input_hash")
    .eq("case_document_id", doc.id)
    .maybeSingle();
  if (searchError) throw searchError;
  const passagesKey = (searchIdx as { input_hash: string | null } | null)?.input_hash ?? `sha256:${doc.content_sha256}`;
  const expected = {
    rules: enrichmentInputHash("rules", doc.content_sha256, passagesKey, RULES_VERSION),
    model: enrichmentInputHash("model", doc.content_sha256, passagesKey, MODEL_PASS_VERSION),
  };
  const current = (source: "rules" | "model") =>
    !payload.force &&
    ((idx ?? []) as Array<{ source: string; input_hash: string | null }>).some(
      (r) => r.source === source && r.input_hash === expected[source],
    );

  const chain = enrichmentModelChain();
  const rulesDue = !current("rules");
  const modelDue = chain.length > 0 && !current("model");
  if (!rulesDue && !modelDue) return { outcome: "unchanged" };

  const passages = await readPassages(db, doc.id);
  const out: Record<string, unknown> = { outcome: "enriched", passages: passages.length };
  if (rulesDue) {
    const firstId = passages.find((p) => p.page === 1)?.id;
    // The case's state reads bare section numbers ("§ 48.355").
    const { data: kase, error: caseError } = await db
      .from("nora_cases")
      .select("jurisdiction")
      .eq("id", doc.case_id)
      .maybeSingle();
    if (caseError) throw caseError;
    const jurisdiction = (kase as { jurisdiction?: string } | null)?.jurisdiction ?? null;
    const verified = verifyCandidates(
      passages.map((p) => ({
        passage: p,
        candidates: ruleCandidates(p.body, { firstOfDocument: p.id === firstId, jurisdiction }),
      })),
    );
    out.rules_kept = await writePass(db, doc, "rules", RULES_VERSION, null, verified);
    await markPassCurrent(db, doc.id, "rules", expected.rules);
    out.rules_refused = verified.rejected;
  }
  if (modelDue) {
    const pass = await modelCandidates(passages, chain);
    if (pass.model) {
      const verified = verifyCandidates(pass.found);
      verified.rejected += pass.rejected;
      out.model_kept = await writePass(db, doc, "model", MODEL_PASS_VERSION, pass.model, verified);
      await markPassCurrent(db, doc.id, "model", expected.model);
      out.model_refused = verified.rejected;
    } else {
      out.model_outcome = "no_answer";
    }
  }
  return out;
}

/** Queue enrichment for indexed documents whose rules pass is missing or stale. */
export async function backfillCaseEnrichment(
  db: Db,
  opts: { limit: number; enqueue: (input: { caseId: string; caseDocumentId: string }) => Promise<void> },
): Promise<number> {
  const { data: indexed, error } = await db
    .from("nora_case_document_search_index")
    .select("case_document_id, case_id, content_sha256")
    .eq("status", "indexed")
    .limit(10_000);
  if (error) throw error;
  const { data: done, error: doneError } = await db
    .from("nora_case_document_enrichment_index")
    .select("case_document_id, content_sha256, version")
    .eq("source", "rules")
    .limit(10_000);
  if (doneError) throw doneError;
  const current = new Set(
    ((done ?? []) as Array<{ case_document_id: string; content_sha256: string; version: string }>)
      .filter((r) => r.version === RULES_VERSION)
      .map((r) => `${r.case_document_id}:${r.content_sha256}`),
  );
  let queued = 0;
  for (const row of (indexed ?? []) as Array<{ case_document_id: string; case_id: string; content_sha256: string }>) {
    if (queued >= opts.limit) break;
    if (current.has(`${row.case_document_id}:${row.content_sha256}`)) continue;
    await opts.enqueue({ caseId: row.case_id, caseDocumentId: row.case_document_id });
    queued++;
  }
  return queued;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export type CaseEnrichmentItem = {
  id: number;
  case_document_id: string;
  page: number;
  kind: EnrichmentKind;
  value: string;
  detail: Record<string, unknown>;
  quote: string;
  source: "rules" | "model";
  method: string;
  model: string | null;
};

type ItemRow = ExportItem;

async function readItems(db: Db, caseId: string, userId: string, sharedOnly: boolean): Promise<ServiceResult<ItemRow[]>> {
  const { data, error } = await db.rpc("nora_case_enrichment_for", {
    p_case_id: caseId,
    p_user_id: userId,
    p_shared_only: sharedOnly,
  });
  if (error) return internalFailure(error);
  return ok(((data ?? []) as ItemRow[]).map((r) => ({ ...r, id: Number(r.id), passage_id: Number(r.passage_id) })));
}

export async function getCaseEnrichment(
  db: Db,
  input: { userId: string; caseId: string; kind?: unknown; documentId?: unknown },
): Promise<ServiceResult<{ items: CaseEnrichmentItem[] }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (input.kind !== undefined && !isEnrichmentKind(input.kind)) return failure("validation", "kind is not a known finding kind.");
  if (input.documentId !== undefined && (typeof input.documentId !== "string" || !isUuid(input.documentId))) {
    return failure("validation", "document must be a case document id.");
  }
  const rows = await readItems(db, input.caseId, input.userId, false);
  if (!rows.ok) return rows;
  return ok({
    items: rows.data
      .filter((r) => (input.kind === undefined || r.kind === input.kind) && (input.documentId === undefined || r.case_document_id === input.documentId))
      .map((r) => ({
        id: r.id,
        case_document_id: r.case_document_id,
        page: r.page,
        kind: r.kind as EnrichmentKind,
        value: r.value,
        detail: r.detail ?? {},
        quote: r.quote,
        source: r.source,
        method: r.method,
        model: r.model,
      })),
  });
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export async function exportCaseCollection(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; includeOwnPrivate?: unknown; now?: Date },
): Promise<ServiceResult<{ filename: string; contentType: string; body: string }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const flag = input.includeOwnPrivate;
  if (flag !== undefined && flag !== "" && !["true", "false", "1", "0", true, false].includes(flag as string | boolean)) {
    return failure("validation", "include_private must be true or false.");
  }
  const withPrivate = flag === true || flag === "true" || flag === "1";
  const args = { p_case_id: input.caseId, p_user_id: input.userId, p_include_own_private: withPrivate };
  const [docs, passages, items] = await Promise.all([
    db.rpc("nora_case_export_documents", args),
    db.rpc("nora_case_export_passages", args),
    readItems(db, input.caseId, input.userId, !withPrivate),
  ]);
  if (docs.error) return internalFailure(docs.error);
  if (passages.error) return internalFailure(passages.error);
  if (!items.ok) return items;

  const exportedAt = (input.now ?? new Date()).toISOString();
  const body = buildCaseExportJsonl({
    case: { id: seat.data.case_id, case_number: seat.data.case_number, title: seat.data.title },
    exportedAt,
    ownPrivateOf: withPrivate ? seat.data.side_id : null,
    documents: (docs.data ?? []) as ExportDocument[],
    passages: ((passages.data ?? []) as ExportPassage[]).map((p) => ({ ...p, id: Number(p.id) })),
    items: items.data,
  });
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.collection.exported",
    title: seat.data.title,
    detail: { case_id: input.caseId, side_id: seat.data.side_id, kind: withPrivate ? "jsonl_with_own_private" : "jsonl" },
  });
  const stem = `case-${(seat.data.case_number ?? seat.data.case_id).replace(/[^A-Za-z0-9-]+/g, "-")}-${exportedAt.slice(0, 10)}`;
  return ok({ filename: `${stem}${withPrivate ? "-with-private" : ""}.jsonl`, contentType: "application/x-ndjson; charset=utf-8", body });
}
