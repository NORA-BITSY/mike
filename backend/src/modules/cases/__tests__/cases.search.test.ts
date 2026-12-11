import { afterEach, describe, expect, it, vi } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

const mocks = vi.hoisted(() => ({ readPdf: vi.fn(), pageTexts: vi.fn() }));
vi.mock("../cases.docket", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cases.docket")>()),
  readPdf: mocks.readPdf,
  pageTexts: mocks.pageTexts,
}));

import { EMBEDDING_DIMENSIONS, setEmbedderForTests, type Embedder } from "../../../lib/search/embeddings";
import type { DbJob } from "../../../lib/dbq/types";
import { searchIndexInputHash } from "../cases.search";
import { setRerankerForTests, type Reranker } from "../../../lib/search/reranker";
import { handleCaseSearchIndex, searchCase } from "../cases.service";

// Who may see which passage is decided in the database
// (src/__tests__/sql/nora-case-search.isolation.sql). These tests cover what
// the service adds: the seat is checked first, the query is bounded, the
// model is optional, and indexing degrades to keywords instead of failing.

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const FILED = "66666666-6666-4666-8666-666666666666";
const DOC = "55555555-5555-4555-8555-555555555555";
const VERSION = "77777777-7777-4777-8777-777777777777";
const SHA = "a".repeat(64);

const seat = { case_id: CASE, side_id: "s", status: "active", title: "In re A.B." };
const coverage = [{ visible: 2, indexed: 2, embedded: 0, no_text: 0, failed: 0 }];
const hit = (over: Record<string, unknown> = {}) => ({
  passage_id: 1,
  case_document_id: FILED,
  title: "Visitation order",
  filed_on: "2026-01-05",
  page_start: 3,
  page_end: 3,
  snippet: "supervised <<visitation>> weekly",
  keyword_rank: 1,
  meaning_rank: null,
  score: 0.0164,
  ...over,
});

function model(over: Partial<Embedder> = {}): Embedder {
  return {
    model: "test-model",
    embedPassages: vi.fn(async (t: readonly string[]) => t.map(() => new Array(EMBEDDING_DIMENSIONS).fill(0))),
    embedQuery: vi.fn(async () => new Array(EMBEDDING_DIMENSIONS).fill(0.5)),
    ...over,
  };
}

afterEach(() => {
  setEmbedderForTests(null);
  setRerankerForTests(null);
  vi.clearAllMocks();
});

describe("searchCase", () => {
  it("checks the seat before anything else and says not found for a foreign case", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(await searchCase(fake.db, { userId: USER, caseId: CASE, query: "visits" })).toMatchObject({
      ok: false,
      kind: "not_found",
    });
    expect(fake.calls).toHaveLength(1);
  });

  it("refuses an empty or overlong query and a bad limit", async () => {
    for (const [query, limit] of [["  ", undefined], ["x".repeat(301), undefined], ["visits", "500"]]) {
      const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [seat] }]);
      expect(await searchCase(fake.db, { userId: USER, caseId: CASE, query, limit })).toMatchObject({
        ok: false,
        kind: "validation",
      });
    }
  });

  it("searches by keywords alone when the model is off, citing the page", async () => {
    setEmbedderForTests(async () => null);
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_search_case_passages", data: [hit()] },
      { rpc: "nora_case_search_coverage", data: coverage },
    ]);
    const result = await searchCase(fake.db, { userId: USER, caseId: CASE, query: " supervised   visits " });
    expect(fake.calls[1].args).toEqual({
      p_case_id: CASE,
      p_user_id: USER,
      p_query: "supervised visits",
      p_embedding: null,
      p_embedding_model: null,
      p_limit: 20,
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        mode: "keyword",
        results: [{ case_document_id: FILED, page: 3, matched: ["words"], title: "Visitation order" }],
        coverage: coverage[0],
      },
    });
  });

  it("adds the meaning list when the model is loaded", async () => {
    setEmbedderForTests(async () => model());
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_search_case_passages", data: [hit({ meaning_rank: 2 })] },
      { rpc: "nora_case_search_coverage", data: coverage },
    ]);
    const result = await searchCase(fake.db, { userId: USER, caseId: CASE, query: "visits", limit: "5" });
    const args = fake.calls[1].args as Record<string, unknown>;
    expect(args.p_embedding_model).toBe("test-model");
    expect(String(args.p_embedding).startsWith("[0.5,0.5")).toBe(true);
    expect(args.p_limit).toBe(5);
    expect(result).toMatchObject({ ok: true, data: { mode: "hybrid", results: [{ matched: ["words", "meaning"] }] } });
  });

  it("falls back to keywords when the query cannot be embedded", async () => {
    setEmbedderForTests(async () => model({ embedQuery: vi.fn(async () => Promise.reject(new Error("onnx"))) }));
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_search_case_passages", data: [] },
      { rpc: "nora_case_search_coverage", data: coverage },
    ]);
    const result = await searchCase(fake.db, { userId: USER, caseId: CASE, query: "visits" });
    expect((fake.calls[1].args as Record<string, unknown>).p_embedding).toBeNull();
    expect(result).toMatchObject({ ok: true, data: { mode: "keyword", results: [] } });
  });
});

describe("searchCase with the reranker", () => {
  const rows = [
    hit({ passage_id: 1, page_start: 1 }),
    hit({ passage_id: 2, page_start: 2 }),
    hit({ passage_id: 3, page_start: 3 }),
  ];
  const bodies = [
    { id: 1, body: "unrelated fees" },
    { id: 2, body: "visits twice a week" },
    { id: 3, body: "visits" },
  ];
  const byLength = (): Reranker => ({
    model: "test-rerank",
    score: vi.fn(async (_q: string, passages: readonly string[]) => passages.map((p) => (p.includes("visits") ? p.length : -1))),
  });

  it("asks for a wider pool, reads only the returned passages, reorders and cuts to the limit", async () => {
    setEmbedderForTests(async () => null);
    const reranker = byLength();
    setRerankerForTests(async () => reranker);
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_search_case_passages", data: rows },
      { table: "nora_case_document_passages", data: bodies },
      { rpc: "nora_case_search_coverage", data: coverage },
    ]);
    const result = await searchCase(fake.db, { userId: USER, caseId: CASE, query: "visits", limit: "2" });
    expect((fake.calls[1].args as Record<string, unknown>).p_limit).toBe(30);
    expect(fake.calls[2].filters).toEqual([["in", "id", [1, 2, 3]]]);
    expect(reranker.score).toHaveBeenCalledWith("visits", ["unrelated fees", "visits twice a week", "visits"]);
    expect(result).toMatchObject({ ok: true, data: { reranked: true, results: [{ page: 2 }, { page: 3 }] } });
    if (result.ok) expect(result.data.results).toHaveLength(2);
    fake.done();
  });

  it("keeps the fused order when the model throws or a passage is missing", async () => {
    setEmbedderForTests(async () => null);
    for (const [reranker, found] of [
      [{ model: "x", score: vi.fn(async () => Promise.reject(new Error("onnx"))) }, bodies],
      [byLength(), bodies.slice(1)],
    ] as Array<[Reranker, typeof bodies]>) {
      setRerankerForTests(async () => reranker);
      const fake = scriptedDb([
        { rpc: "nora_case_memberships", data: [seat] },
        { rpc: "nora_search_case_passages", data: rows },
        { table: "nora_case_document_passages", data: found },
        { rpc: "nora_case_search_coverage", data: coverage },
      ]);
      const result = await searchCase(fake.db, { userId: USER, caseId: CASE, query: "visits" });
      expect(result).toMatchObject({ ok: true, data: { reranked: false, results: [{ page: 1 }, { page: 2 }, { page: 3 }] } });
    }
  });

  it("does not read passages when the reranker is off", async () => {
    setEmbedderForTests(async () => null);
    setRerankerForTests(async () => null);
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_search_case_passages", data: rows },
      { rpc: "nora_case_search_coverage", data: coverage },
    ]);
    const result = await searchCase(fake.db, { userId: USER, caseId: CASE, query: "visits" });
    expect((fake.calls[1].args as Record<string, unknown>).p_limit).toBe(20);
    expect(result).toMatchObject({ ok: true, data: { reranked: false } });
    fake.done();
  });
});

describe("handleCaseSearchIndex", () => {
  const job = (payload: Record<string, unknown>) =>
    ({ id: "j", kind: "case.search_index", payload, attempts: 0, max_attempts: 3 }) as unknown as DbJob;
  const target = [
    { table: "nora_case_documents", data: { id: FILED, case_id: CASE, content_sha256: SHA, withdrawn_at: null, document_id: DOC } },
    { table: "documents", data: { current_version_id: VERSION } },
    { table: "document_versions", data: { file_type: "pdf", storage_path: "s", pdf_storage_path: "s" } },
  ];

  it("rejects a malformed payload without retrying", async () => {
    await expect(handleCaseSearchIndex(scriptedDb([]).db, job({ caseDocumentId: "x" }))).rejects.toThrow(
      "invalid_payload",
    );
  });

  it("stores page-cited passages with embeddings when the model is on", async () => {
    setEmbedderForTests(async () => model());
    mocks.readPdf.mockResolvedValue({ bytes: Buffer.from("x"), searchable: null });
    mocks.pageTexts.mockResolvedValue(["The court ordered supervised visitation.", "", "Permanency plan review hearing."]);
    const fake = scriptedDb([
      ...target,
      { table: "nora_case_document_search_index", data: null },
      { table: "nora_case_document_signatures", op: "upsert" },
      { rpc: "nora_replace_case_document_passages", data: 2 },
      { table: "nora_case_document_search_index", op: "update" },
      { table: "db_jobs", op: "insert", data: { id: "enrich-job" } },
    ]);
    const out = await handleCaseSearchIndex(fake.db, job({ caseId: CASE, caseDocumentId: FILED }));
    expect(out).toEqual({ outcome: "indexed", pages: 3, passages: 2, embedded: true });
    // Pages too short to compare get no signature; the page count is kept.
    expect(fake.calls[4].payload).toMatchObject({ case_document_id: FILED, page_count: 3, pages: [] });
    expect(fake.calls[6].payload).toEqual({
      input_hash: searchIndexInputHash({ content_sha256: SHA, file_type: "pdf", storage_path: "s", pdf_storage_path: "s" }, "test-model"),
    });
    const args = fake.calls[5].args as { p_passages: Array<Record<string, unknown>>; p_embedding_model: string };
    expect(args.p_embedding_model).toBe("test-model");
    expect(args.p_passages.map((p) => p.page_start)).toEqual([1, 3]);
    expect((args.p_passages[0].embedding as number[]).length).toBe(EMBEDDING_DIMENSIONS);
  });

  it("indexes for keywords when embedding fails, so import is never blocked", async () => {
    setEmbedderForTests(async () => model({ embedPassages: vi.fn(async () => Promise.reject(new Error("oom"))) }));
    mocks.readPdf.mockResolvedValue({ bytes: Buffer.from("x"), searchable: null });
    mocks.pageTexts.mockResolvedValue(["The court ordered supervised visitation."]);
    const fake = scriptedDb([
      ...target,
      { table: "nora_case_document_search_index", data: null },
      { table: "nora_case_document_signatures", op: "upsert" },
      { rpc: "nora_replace_case_document_passages", data: 1 },
      // No input hash: an index that should have embeddings is not current.
      { table: "db_jobs", op: "insert", data: { id: "enrich-job" } },
    ]);
    const out = await handleCaseSearchIndex(fake.db, job({ caseId: CASE, caseDocumentId: FILED }));
    expect(out).toMatchObject({ outcome: "indexed", embedded: false });
    fake.done();
    const args = fake.calls[5].args as { p_passages: Array<Record<string, unknown>>; p_embedding_model: unknown };
    expect(args.p_embedding_model).toBeNull();
    expect(args.p_passages[0].embedding).toBeNull();
  });

  it("skips a document already indexed from the same file with the same model", async () => {
    setEmbedderForTests(async () => null);
    const fake = scriptedDb([
      ...target,
      {
        table: "nora_case_document_search_index",
        data: {
          content_sha256: SHA,
          status: "indexed",
          embedding_model: null,
          input_hash: searchIndexInputHash({ content_sha256: SHA, file_type: "pdf", storage_path: "s", pdf_storage_path: "s" }, null),
        },
      },
    ]);
    expect(await handleCaseSearchIndex(fake.db, job({ caseId: CASE, caseDocumentId: FILED }))).toEqual({
      outcome: "unchanged",
    });
    expect(mocks.readPdf).not.toHaveBeenCalled();
  });

  it("indexes again when the row predates input hashes or an input changed", async () => {
    setEmbedderForTests(async () => null);
    mocks.readPdf.mockResolvedValue({ bytes: Buffer.from("x"), searchable: null });
    mocks.pageTexts.mockResolvedValue([""]);
    const stale = [
      { content_sha256: SHA, status: "indexed", embedding_model: null, input_hash: null },
      {
        content_sha256: SHA,
        status: "indexed",
        embedding_model: null,
        // Made with a model that is now off.
        input_hash: searchIndexInputHash({ content_sha256: SHA, file_type: "pdf", storage_path: "s", pdf_storage_path: "s" }, "old-model"),
      },
    ];
    for (const existing of stale) {
      const fake = scriptedDb([
        ...target,
        { table: "nora_case_document_search_index", data: existing },
        { table: "nora_case_document_signatures", op: "upsert" },
        { rpc: "nora_replace_case_document_passages", data: 0 },
        { table: "nora_case_document_search_index", op: "update" },
      ]);
      expect(await handleCaseSearchIndex(fake.db, job({ caseId: CASE, caseDocumentId: FILED }))).toMatchObject({
        outcome: "no_text",
      });
      fake.done();
    }
  });

  it("changes the input hash with the rendition read, the model and the bytes", () => {
    const base = { content_sha256: SHA, file_type: "pdf", storage_path: "s", pdf_storage_path: "s" };
    const h = searchIndexInputHash(base, null);
    expect(searchIndexInputHash({ ...base, pdf_storage_path: "ocr" }, null)).not.toBe(h);
    expect(searchIndexInputHash(base, "m")).not.toBe(h);
    expect(searchIndexInputHash({ ...base, content_sha256: "b".repeat(64) }, null)).not.toBe(h);
    expect(searchIndexInputHash({ ...base }, null)).toBe(h);
  });

  it("records an unreadable PDF as failed instead of throwing", async () => {
    setEmbedderForTests(async () => null);
    mocks.readPdf.mockResolvedValue({ bytes: Buffer.from("x"), searchable: null });
    mocks.pageTexts.mockResolvedValue(null);
    const fake = scriptedDb([
      ...target,
      { table: "nora_case_document_search_index", data: null },
      { rpc: "nora_replace_case_document_passages", data: 0 },
    ]);
    expect(await handleCaseSearchIndex(fake.db, job({ caseId: CASE, caseDocumentId: FILED }))).toEqual({
      outcome: "failed",
    });
    expect(fake.calls[4].args).toMatchObject({ p_status: "failed", p_error_kind: "unreadable_pdf" });
  });
});
