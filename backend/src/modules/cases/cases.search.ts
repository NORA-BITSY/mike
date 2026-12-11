// Page-cited search over a case's documents (docs/nora-case-search.md).
//
// Indexing: one durable job per filed document (case.search_index, queued
// on every filing, including the parts a docket load files) reads the PDF's
// pages, cuts them into passages that never cross a page, and stores them
// with the case, document and page. When the local embedding model is on
// (NORA_SEARCH_EMBEDDINGS=local) each passage also gets an embedding; when
// it is off or fails, the passages are stored for keyword search alone.
// Indexing never changes the record and its failure never undoes a filing.
//
// Searching: the caller's seat is checked first, then one database function
// ranks passages by keywords and, when a query embedding is available, by
// meaning, fused with reciprocal rank fusion. The function applies the same
// visibility rule as the document list, so a passage from another case, or
// from another side's private documents, is never a candidate.

import { NonRetryableJobError } from "../../lib/dbq/runner";
import type { DbJob } from "../../lib/dbq/types";
import { inputHash, isCurrent, STAGE_VERSIONS } from "../../lib/ingest/inputHash";
import { pageSignatures, SIGNATURE_VERSION, type PageSignature } from "../../lib/ingest/nearDuplicates";
import { getEmbedder, type Embedder } from "../../lib/search/embeddings";
import { PASSAGE_OVERLAP, PASSAGE_WORDS, passagesFromPages, type Passage } from "../../lib/search/passages";
import { getReranker, orderByScores } from "../../lib/search/reranker";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import { pageTexts, readPdf } from "./cases.docket";
import { queueCaseEnrichment } from "./cases.enrichment";
import { requireMembership } from "./cases.shared";

export const MAX_SEARCH_QUERY = 300;
export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 50;
/** Candidates the reranker reads when it is on: at least this many. */
export const RERANK_POOL = 30;

// ---------------------------------------------------------------------------
// Indexing
// ---------------------------------------------------------------------------

export type CaseSearchIndexPayload = { caseId: string; caseDocumentId: string; force?: boolean };

type IndexTarget = {
  id: string;
  case_id: string;
  content_sha256: string;
  withdrawn_at: string | null;
  file_type: string | null;
  storage_path: string | null;
  pdf_storage_path: string | null;
};

async function readIndexTarget(db: Db, caseDocumentId: string): Promise<IndexTarget | null> {
  const { data: filed, error } = await db
    .from("nora_case_documents")
    .select("id, case_id, content_sha256, withdrawn_at, document_id")
    .eq("id", caseDocumentId)
    .maybeSingle();
  if (error) throw error;
  if (!filed) return null;
  const { data: doc, error: docError } = await db
    .from("documents")
    .select("current_version_id")
    .eq("id", filed.document_id)
    .maybeSingle();
  if (docError) throw docError;
  let version: { file_type: string | null; storage_path: string | null; pdf_storage_path: string | null } | null =
    null;
  if (doc?.current_version_id) {
    const { data: v, error: vError } = await db
      .from("document_versions")
      .select("file_type, storage_path, pdf_storage_path")
      .eq("id", doc.current_version_id)
      .maybeSingle();
    if (vError) throw vError;
    version = v;
  }
  return {
    id: filed.id,
    case_id: filed.case_id,
    content_sha256: filed.content_sha256,
    withdrawn_at: filed.withdrawn_at,
    file_type: version?.file_type ?? null,
    storage_path: version?.storage_path ?? null,
    pdf_storage_path: version?.pdf_storage_path ?? null,
  };
}

async function currentIndex(
  db: Db,
  caseDocumentId: string,
): Promise<{ content_sha256: string; status: string; embedding_model: string | null; input_hash: string | null } | null> {
  const { data, error } = await db
    .from("nora_case_document_search_index")
    .select("content_sha256, status, embedding_model, input_hash")
    .eq("case_document_id", caseDocumentId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function writeIndex(
  db: Db,
  target: IndexTarget,
  outcome: { status: "indexed" | "no_text" | "failed"; errorKind?: string },
  passages: Passage[],
  embeddings: number[][] | null,
  model: string | null,
): Promise<number> {
  const { data, error } = await db.rpc("nora_replace_case_document_passages", {
    p_case_document_id: target.id,
    p_content_sha256: target.content_sha256,
    p_status: outcome.status,
    p_embedding_model: embeddings ? model : null,
    p_error_kind: outcome.errorKind ?? null,
    p_passages: passages.map((p, i) => ({
      page_start: p.pageStart,
      page_end: p.pageEnd,
      body: p.body,
      embedding: embeddings ? embeddings[i] : null,
    })),
  });
  if (error) throw error;
  return (data as number | null) ?? 0;
}

/**
 * Everything that decides a document's passages, embeddings and page
 * signatures: the bytes, which rendition is read, the embedding model, the
 * passage cutting and the signature method.
 */
export function searchIndexInputHash(
  target: Pick<IndexTarget, "content_sha256" | "file_type" | "storage_path" | "pdf_storage_path">,
  model: string | null,
): string {
  return inputHash("search_index", STAGE_VERSIONS.search_index, {
    content_sha256: target.content_sha256,
    file_type: target.file_type,
    // The searchable copy, when there is one, is what pageTexts reads.
    reads: target.pdf_storage_path && target.pdf_storage_path !== target.storage_path ? "searchable_copy" : "original",
    embedding_model: model,
    passage_words: PASSAGE_WORDS,
    passage_overlap: PASSAGE_OVERLAP,
    signatures: SIGNATURE_VERSION,
  });
}

async function markIndexCurrent(db: Db, caseDocumentId: string, hash: string): Promise<void> {
  const { error } = await db
    .from("nora_case_document_search_index")
    .update({ input_hash: hash })
    .eq("case_document_id", caseDocumentId);
  if (error) throw error;
}

async function writeSignatures(
  db: Db,
  target: IndexTarget,
  pageCount: number,
  pages: PageSignature[],
): Promise<void> {
  const { error } = await db.from("nora_case_document_signatures").upsert(
    {
      case_document_id: target.id,
      case_id: target.case_id,
      content_sha256: target.content_sha256,
      method: SIGNATURE_VERSION,
      page_count: pageCount,
      pages,
      signed_at: new Date().toISOString(),
    },
    { onConflict: "case_document_id" },
  );
  if (error) throw error;
}

async function embedOrNull(embedder: Embedder | null, passages: Passage[]): Promise<number[][] | null> {
  if (!embedder || passages.length === 0) return null;
  try {
    return await embedder.embedPassages(passages.map((p) => p.body));
  } catch (error) {
    console.error("[case-search] embedding failed; the document is indexed for keywords only", {
      kind: (error as { code?: string }).code ?? "embedding.failed",
    });
    return null;
  }
}

/**
 * Worker: (re)build one document's passages. Re-runnable; a document whose
 * file and model are unchanged since it was indexed is skipped.
 */
export async function handleCaseSearchIndex(db: Db, job: DbJob): Promise<Record<string, unknown>> {
  const payload = job.payload as Partial<CaseSearchIndexPayload>;
  const { caseDocumentId } = payload;
  if (typeof caseDocumentId !== "string" || !isUuid(caseDocumentId)) {
    throw new NonRetryableJobError("invalid_payload");
  }
  const target = await readIndexTarget(db, caseDocumentId);
  if (!target) return { outcome: "not_found" };
  if (target.withdrawn_at) return { outcome: "withdrawn" };

  const embedder = await getEmbedder();
  const model = embedder?.model ?? null;
  const existing = await currentIndex(db, target.id);
  const expected = searchIndexInputHash(target, model);
  if (!payload.force && isCurrent(existing, expected)) {
    return { outcome: "unchanged" };
  }

  if (target.file_type !== "pdf") {
    await writeIndex(db, target, { status: "no_text", errorKind: "not_pdf" }, [], null, null);
    await writeSignatures(db, target, 0, []);
    await markIndexCurrent(db, target.id, expected);
    return { outcome: "no_text" };
  }
  const source = await readPdf(target);
  if (!source) {
    // Storage may be catching up: let the runner retry before giving up.
    if (job.attempts + 1 < job.max_attempts) throw new Error("case document file is not in storage");
    await writeIndex(db, target, { status: "failed", errorKind: "file_missing" }, [], null, null);
    return { outcome: "failed" };
  }
  const texts = await pageTexts(source);
  if (!texts) {
    await writeIndex(db, target, { status: "failed", errorKind: "unreadable_pdf" }, [], null, null);
    return { outcome: "failed" };
  }
  const passages = passagesFromPages(texts);
  const signatures = pageSignatures(texts);
  await writeSignatures(db, target, texts.length, signatures);
  if (passages.length === 0) {
    await writeIndex(db, target, { status: "no_text" }, [], null, null);
    await markIndexCurrent(db, target.id, expected);
    return { outcome: "no_text", pages: texts.length };
  }
  const embeddings = await embedOrNull(embedder, passages);
  const stored = await writeIndex(db, target, { status: "indexed" }, passages, embeddings, model);
  // An index that should have embeddings and has none is not current: the
  // next run (or backfill) tries the model again.
  if (!embedder || embeddings) await markIndexCurrent(db, target.id, expected);
  // New passages drop the old findings with them; enrich them afresh.
  await queueCaseEnrichment(db, { caseId: target.case_id, caseDocumentId: target.id, force: true });
  return { outcome: "indexed", pages: texts.length, passages: stored, embedded: embeddings !== null };
}

// ---------------------------------------------------------------------------
// Searching
// ---------------------------------------------------------------------------

export type CaseSearchResult = {
  case_document_id: string;
  title: string;
  filed_on: string | null;
  page: number;
  page_end: number;
  /** Plain text; the words that matched are wrapped in << and >>. */
  snippet: string;
  /** Which lists found it: words, meaning, or both. */
  matched: Array<"words" | "meaning">;
  score: number;
};

export type CaseSearchCoverage = {
  visible: number;
  indexed: number;
  embedded: number;
  no_text: number;
  failed: number;
};

export type CaseSearchView = {
  query: string;
  /** "hybrid" when the meaning model took part, "keyword" otherwise. */
  mode: "hybrid" | "keyword";
  /** True when the rerank model put the results in its order. */
  reranked: boolean;
  results: CaseSearchResult[];
  coverage: CaseSearchCoverage;
};

type SearchRow = {
  passage_id: number;
  case_document_id: string;
  title: string;
  filed_on: string | null;
  page_start: number;
  page_end: number;
  snippet: string;
  keyword_rank: number | null;
  meaning_rank: number | null;
  score: number;
};

/**
 * The rows in the rerank model's order, or null to keep the fused order.
 * Only passages the search function already returned for this reader are
 * read, by id, so reranking never widens what the reader can see.
 */
async function rerankRows(
  db: Db,
  reranker: NonNullable<Awaited<ReturnType<typeof getReranker>>>,
  query: string,
  rows: SearchRow[],
): Promise<SearchRow[] | null> {
  try {
    const ids = rows.map((r) => r.passage_id);
    const { data, error } = await db.from("nora_case_document_passages").select("id, body").in("id", ids);
    if (error) throw error;
    const bodies = new Map(((data ?? []) as Array<{ id: number; body: string }>).map((p) => [Number(p.id), p.body]));
    if (ids.some((id) => !bodies.has(Number(id)))) return null;
    const scores = await reranker.score(query, ids.map((id) => bodies.get(Number(id)) as string));
    return orderByScores(rows, scores);
  } catch (error) {
    console.error("[case-search] reranking failed; keeping the fused order", {
      kind: (error as { code?: string }).code ?? "rerank.failed",
    });
    return null;
  }
}

export async function searchCase(
  db: Db,
  input: { userId: string; caseId: string; query: unknown; limit?: unknown },
): Promise<ServiceResult<CaseSearchView>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const query = typeof input.query === "string" ? input.query.replace(/\s+/g, " ").trim() : "";
  if (!query || query.length > MAX_SEARCH_QUERY) {
    return failure("validation", `q must be 1 to ${MAX_SEARCH_QUERY} characters.`);
  }
  let limit = DEFAULT_SEARCH_LIMIT;
  if (input.limit !== undefined) {
    const n = Number(input.limit);
    if (!Number.isInteger(n) || n < 1 || n > MAX_SEARCH_LIMIT) {
      return failure("validation", `limit must be a whole number from 1 to ${MAX_SEARCH_LIMIT}.`);
    }
    limit = n;
  }

  let vector: number[] | null = null;
  const embedder = await getEmbedder();
  if (embedder) {
    try {
      vector = await embedder.embedQuery(query);
    } catch (error) {
      console.error("[case-search] query embedding failed; searching by keywords", {
        kind: (error as { code?: string }).code ?? "embedding.failed",
      });
    }
  }

  const reranker = await getReranker();
  const { data, error } = await db.rpc("nora_search_case_passages", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_query: query,
    p_embedding: vector ? `[${vector.join(",")}]` : null,
    p_embedding_model: vector && embedder ? embedder.model : null,
    p_limit: reranker ? Math.min(MAX_SEARCH_LIMIT, Math.max(limit, RERANK_POOL)) : limit,
  });
  if (error) return internalFailure(error);
  let rows = (data ?? []) as SearchRow[];
  let reranked = false;
  if (reranker && rows.length > 1) {
    const ordered = await rerankRows(db, reranker, query, rows);
    if (ordered) {
      rows = ordered;
      reranked = true;
    }
  }
  rows = rows.slice(0, limit);
  const { data: cov, error: covError } = await db.rpc("nora_case_search_coverage", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
  });
  if (covError) return internalFailure(covError);
  const coverage = ((cov ?? []) as CaseSearchCoverage[])[0] ?? {
    visible: 0,
    indexed: 0,
    embedded: 0,
    no_text: 0,
    failed: 0,
  };

  return ok({
    query,
    mode: vector ? "hybrid" : "keyword",
    reranked,
    coverage,
    results: rows.map((r) => ({
      case_document_id: r.case_document_id,
      title: r.title,
      filed_on: r.filed_on,
      page: r.page_start,
      page_end: r.page_end,
      snippet: r.snippet,
      matched: [
        ...(r.keyword_rank !== null ? (["words"] as const) : []),
        ...(r.meaning_rank !== null ? (["meaning"] as const) : []),
      ],
      score: Number(r.score),
    })),
  });
}

// ---------------------------------------------------------------------------
// Backfill
// ---------------------------------------------------------------------------

/**
 * Queue the index for filed documents that have none, or whose index is
 * out of date, failed or made before input hashes were kept. With all, every live document is queued; the job
 * itself skips one that is already current. Returns how many were queued.
 */
export async function backfillCaseSearch(
  db: Db,
  opts: { limit: number; all?: boolean; enqueue: (input: { caseId: string; caseDocumentId: string }) => Promise<void> },
): Promise<number> {
  const { data: filed, error } = await db
    .from("nora_case_documents")
    .select("id, case_id, content_sha256")
    .is("withdrawn_at", null)
    .order("created_at", { ascending: true })
    .limit(10_000);
  if (error) throw error;
  const rows = (filed ?? []) as Array<{ id: string; case_id: string; content_sha256: string }>;
  const known = new Map<string, { content_sha256: string; status: string; input_hash: string | null }>();
  if (!opts.all) {
    const { data: idx, error: idxError } = await db
      .from("nora_case_document_search_index")
      .select("case_document_id, content_sha256, status, input_hash")
      .limit(10_000);
    if (idxError) throw idxError;
    for (const r of (idx ?? []) as Array<{ case_document_id: string; content_sha256: string; status: string; input_hash: string | null }>) {
      known.set(r.case_document_id, r);
    }
  }
  let queued = 0;
  for (const row of rows) {
    if (queued >= opts.limit) break;
    const k = known.get(row.id);
    if (k && k.content_sha256 === row.content_sha256 && k.status !== "failed" && k.input_hash) continue;
    await opts.enqueue({ caseId: row.case_id, caseDocumentId: row.id });
    queued++;
  }
  return queued;
}
