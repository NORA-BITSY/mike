import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

const mocks = vi.hoisted(() => ({
  recordAudit: vi.fn(),
  enqueueDbJob: vi.fn(),
  dropboxAccessToken: vi.fn(),
  getDropboxMetadata: vi.fn(),
  downloadDropboxFile: vi.fn(),
}));
vi.mock("../../../lib/audit", () => ({ recordAudit: mocks.recordAudit }));
vi.mock("../../../lib/dbq/enqueue", () => ({ enqueueDbJob: mocks.enqueueDbJob }));
vi.mock("../../../lib/integrations/dropbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/integrations/dropbox")>()),
  dropboxAccessToken: mocks.dropboxAccessToken,
  getDropboxMetadata: mocks.getDropboxMetadata,
  downloadDropboxFile: mocks.downloadDropboxFile,
}));

import { DropboxError } from "../../../lib/integrations/dropbox";
import {
  fileCaseDocument,
  getCaseDocumentFile,
  handleCaseDropboxImport,
  listCaseDocuments,
  listCaseImports,
  startCaseDropboxImport,
  withdrawCaseDocument,
} from "../cases.service";
import type { DbJob } from "../../../lib/dbq/types";

// The database decides who reads which document and who may file what
// (src/__tests__/sql/nora-case-documents.isolation.sql). These tests cover
// what the service adds: the gate comes first, every read goes through
// nora_case_documents_for, a file is served only after it is found there,
// and refusals come back without the database's words.

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const SIDE = "33333333-3333-4333-8333-333333333333";
const OTHER_SIDE = "44444444-4444-4444-8444-444444444444";
const DOC = "55555555-5555-4555-8555-555555555555";
const FILED = "66666666-6666-4666-8666-666666666666";
const SHA = "a".repeat(64);

const seat = (over: Record<string, unknown> = {}) => ({
  case_id: CASE,
  title: "In re A.B.",
  jurisdiction: "us-wi",
  case_number: null,
  status: "active",
  created_at: "2026-12-09T00:00:00Z",
  updated_at: "2026-12-09T00:00:00Z",
  member_id: "77777777-7777-4777-8777-777777777777",
  side_id: SIDE,
  side_kind: "parent",
  side_label: "Father",
  role: "party",
  is_admin: true,
  ...over,
});

const row = (over: Record<string, unknown> = {}) => ({
  id: FILED,
  case_id: CASE,
  side_id: SIDE,
  document_id: DOC,
  added_by: USER,
  visibility: "shared",
  title: "Petition",
  filed_on: null,
  source: "upload",
  source_ref: null,
  content_sha256: SHA,
  withdrawn_at: null,
  withdrawn_by: null,
  created_at: "2026-12-10T00:00:00Z",
  version_id: "88888888-8888-4888-8888-888888888888",
  filename: "petition.pdf",
  file_type: "pdf",
  size_bytes: 1000,
  page_count: 3,
  textless_page_count: 0,
  storage_path: `documents/${USER}/${DOC}/source.pdf`,
  pdf_storage_path: `documents/${USER}/${DOC}/source.pdf`,
  ...over,
});

beforeEach(() => {
  mocks.recordAudit.mockReset();
  mocks.enqueueDbJob.mockReset();
  mocks.dropboxAccessToken.mockReset();
  mocks.getDropboxMetadata.mockReset();
  mocks.downloadDropboxFile.mockReset();
});

describe("reading a case's documents", () => {
  it("passes the gate, then reads only through the reader-scoped function", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row()] },
      { rpc: "nora_case_document_checks_for", data: [] },
    ]);
    const result = await listCaseDocuments(fake.db, { userId: USER, caseId: CASE });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fake.calls[1].args).toEqual({ p_case_id: CASE, p_user_id: USER });
    expect(fake.calls[2].args).toEqual({ p_case_id: CASE, p_user_id: USER });
    expect(result.data.documents[0].case_number_check).toBeNull();
    // Storage keys stay on the server.
    expect(result.data.documents[0]).not.toHaveProperty("storage_path");
    expect(result.data.documents[0]).not.toHaveProperty("pdf_storage_path");
    expect(result.data.documents[0].has_searchable_copy).toBe(false);
    fake.done();
  });

  it("says a searchable copy exists only when the rendition differs from the file", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row({ pdf_storage_path: "converted-pdfs/x.pdf" })] },
      { rpc: "nora_case_document_checks_for", data: [] },
    ]);
    const result = await listCaseDocuments(fake.db, { userId: USER, caseId: CASE });
    expect(result.ok && result.data.documents[0].has_searchable_copy).toBe(true);
  });

  it("lists each document's case-number check beside it", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row()] },
      {
        rpc: "nora_case_document_checks_for",
        data: [
          {
            case_document_id: FILED,
            case_number_status: "corrected",
            case_number_found: "20243C000051",
            engine: "text_layer",
            checked_at: "2026-12-10T01:00:00Z",
          },
        ],
      },
    ]);
    const result = await listCaseDocuments(fake.db, { userId: USER, caseId: CASE });
    expect(result.ok && result.data.documents[0].case_number_check).toEqual({
      status: "corrected",
      found: "20243C000051",
      engine: "text_layer",
      checked_at: "2026-12-10T01:00:00Z",
    });
  });

  it("answers not found for a case the caller is not on", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(await listCaseDocuments(fake.db, { userId: USER, caseId: CASE })).toMatchObject({
      ok: false,
      kind: "not_found",
    });
    fake.done();
  });

  it("never queries a case table directly from the documents file", () => {
    const source = readFileSync(path.resolve(__dirname, "../cases.documents.ts"), "utf8");
    expect(source).not.toMatch(/from\(\s*"nora_/);
  });
});

describe("serving a file", () => {
  it("serves only a document the caller's side can see", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row({ id: "99999999-9999-4999-8999-999999999999" })] },
    ]);
    expect(
      await getCaseDocumentFile(fake.db, {
        userId: USER,
        caseId: CASE,
        caseDocumentId: FILED,
        rendition: "original",
      }),
    ).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("serves the OCR copy on request and the file as filed otherwise", async () => {
    const withCopy = row({ pdf_storage_path: "converted-pdfs/searchable.pdf" });
    for (const [rendition, expected] of [
      ["searchable", "converted-pdfs/searchable.pdf"],
      ["original", withCopy.storage_path],
    ] as const) {
      const fake = scriptedDb([
        { rpc: "nora_case_memberships", data: [seat()] },
        { rpc: "nora_case_documents_for", data: [withCopy] },
      ]);
      const result = await getCaseDocumentFile(fake.db, {
        userId: USER,
        caseId: CASE,
        caseDocumentId: FILED,
        rendition,
      });
      expect(result.ok && result.data.storagePath).toBe(expected);
    }
  });
});

describe("filing an upload", () => {
  it("validates before any query", async () => {
    const fake = scriptedDb([]);
    for (const body of [
      null,
      { document_id: "nope", visibility: "shared" },
      { document_id: DOC, visibility: "everyone" },
      { document_id: DOC, visibility: "side", filed_on: "12/01/2024" },
      { document_id: DOC, visibility: "side", title: "x".repeat(301) },
    ]) {
      const result = await fileCaseDocument(fake.db, { userId: USER, caseId: CASE, body });
      expect(result).toMatchObject({ ok: false, kind: "validation" });
    }
    fake.done();
  });

  it("files under the caller's side without naming one, and audits ids only", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_file_case_document", data: FILED },
    ]);
    const result = await fileCaseDocument(fake.db, {
      userId: USER,
      caseId: CASE,
      body: { document_id: DOC, visibility: "side", title: "Father's notes", filed_on: "2024-03-01" },
    });
    expect(result).toEqual({ ok: true, data: { id: FILED } });
    expect(fake.calls[1].args).toEqual({
      p_case_id: CASE,
      p_user_id: USER,
      p_document_id: DOC,
      p_visibility: "side",
      p_title: "Father's notes",
      p_filed_on: "2024-03-01",
      p_source: "upload",
      p_source_ref: null,
    });
    const audit = mocks.recordAudit.mock.calls[0][1];
    expect(audit.action).toBe("case.document.filed");
    expect(JSON.stringify(audit.detail)).not.toContain("Father's notes");
    // The case-number check is queued for the new filing, once.
    expect(mocks.enqueueDbJob).toHaveBeenCalledWith(fake.db, {
      kind: "case.document_check",
      payload: { caseId: CASE, userId: USER, caseDocumentId: FILED },
      dedupeKey: `case-check:${FILED}`,
      maxAttempts: 3,
    });
    fake.done();
  });

  it("defaults the title to the file name, read from the caller's own row", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { table: "documents", data: { current_version_id: "v1" } },
      { table: "document_versions", data: { filename: "12 - Order for Temporary Custody.pdf" } },
      { rpc: "nora_file_case_document", data: FILED },
    ]);
    await fileCaseDocument(fake.db, {
      userId: USER,
      caseId: CASE,
      body: { document_id: DOC, visibility: "shared" },
    });
    expect(fake.calls[1].filters).toContainEqual(["eq", "user_id", USER]);
    expect((fake.calls[3].args as { p_title: string }).p_title).toBe("12 - Order for Temporary Custody");
  });

  it("answers someone else's document like a missing one, and a duplicate as a conflict", async () => {
    for (const [code, kind] of [
      ["42501", "not_found"],
      ["23505", "conflict"],
      ["55000", "conflict"],
    ]) {
      const fake = scriptedDb([
        { rpc: "nora_case_memberships", data: [seat()] },
        { rpc: "nora_file_case_document", error: { code, message: "internal words" } },
      ]);
      const result = await fileCaseDocument(fake.db, {
        userId: USER,
        caseId: CASE,
        body: { document_id: DOC, visibility: "shared", title: "T" },
      });
      expect(result).toMatchObject({ ok: false, kind });
      expect(JSON.stringify(result)).not.toContain("internal words");
    }
    expect(mocks.recordAudit).not.toHaveBeenCalled();
  });
});

describe("withdrawing a filing", () => {
  it("is not found when the caller's side cannot see it", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [] },
    ]);
    expect(
      await withdrawCaseDocument(fake.db, { userId: USER, caseId: CASE, caseDocumentId: FILED }),
    ).toMatchObject({ ok: false, kind: "not_found" });
    fake.done();
  });

  it("refuses another side's shared filing as forbidden", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row({ side_id: OTHER_SIDE })] },
      { rpc: "nora_withdraw_case_document", error: { code: "42501" } },
    ]);
    expect(
      await withdrawCaseDocument(fake.db, { userId: USER, caseId: CASE, caseDocumentId: FILED }),
    ).toMatchObject({ ok: false, kind: "forbidden" });
  });
});

describe("starting a Dropbox import", () => {
  it("takes Dropbox ids only, never paths or links", async () => {
    const fake = scriptedDb([]);
    for (const file_ids of [
      [],
      ["/litigation-db/x.pdf"],
      ["https://www.dropbox.com/s/abc/x.pdf"],
      ["id:abc", "../etc"],
    ]) {
      const result = await startCaseDropboxImport(fake.db, {
        userId: USER,
        caseId: CASE,
        body: { file_ids, visibility: "shared" },
      });
      expect(result).toMatchObject({ ok: false, kind: "validation" });
    }
    fake.done();
  });

  it("refuses when the caller has not connected Dropbox, before queueing", async () => {
    mocks.dropboxAccessToken.mockRejectedValue(
      new DropboxError("dropbox.not_connected", "Connect Dropbox first."),
    );
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [seat()] }]);
    expect(
      await startCaseDropboxImport(fake.db, {
        userId: USER,
        caseId: CASE,
        body: { file_ids: ["id:abc"], visibility: "shared" },
      }),
    ).toEqual({ ok: false, kind: "conflict", detail: "Connect Dropbox first." });
    expect(mocks.enqueueDbJob).not.toHaveBeenCalled();
  });

  it("queues one deduplicated job per distinct file", async () => {
    mocks.dropboxAccessToken.mockResolvedValue("token");
    mocks.enqueueDbJob.mockResolvedValue({ id: "job" });
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [seat()] }]);
    const result = await startCaseDropboxImport(fake.db, {
      userId: USER,
      caseId: CASE,
      body: { file_ids: ["id:a", "id:b", "id:a"], visibility: "side" },
    });
    expect(result).toEqual({ ok: true, data: { queued: 2 } });
    expect(mocks.enqueueDbJob.mock.calls.map((call) => call[1].dedupeKey)).toEqual([
      `case-dropbox:${CASE}:${USER}:id:a`,
      `case-dropbox:${CASE}:${USER}:id:b`,
    ]);
    expect(mocks.enqueueDbJob.mock.calls[0][1].payload).toEqual({
      caseId: CASE,
      userId: USER,
      fileId: "id:a",
      visibility: "side",
      filedOn: null,
    });
  });

  it("does not import into a closed case", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [seat({ status: "closed" })] }]);
    expect(
      await startCaseDropboxImport(fake.db, {
        userId: USER,
        caseId: CASE,
        body: { file_ids: ["id:a"], visibility: "shared" },
      }),
    ).toMatchObject({ ok: false, kind: "conflict" });
  });
});

describe("the import job", () => {
  const job = (payload: Record<string, unknown>): DbJob => ({
    id: "job-1",
    kind: "case.dropbox_import",
    payload,
    status: "running",
    attempts: 1,
    max_attempts: 4,
    run_at: "",
    claimed_at: null,
    finished_at: null,
    last_error: null,
    dedupe_key: null,
    result: null,
    created_at: "",
  });

  it("files nothing for someone no longer on the case, without retrying", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    await expect(
      handleCaseDropboxImport(
        fake.db,
        job({ caseId: CASE, userId: USER, fileId: "id:a", visibility: "shared", filedOn: null }),
      ),
    ).rejects.toMatchObject({ message: "not_on_case", reportLevel: null });
  });

  it("refuses a malformed payload", async () => {
    const fake = scriptedDb([]);
    await expect(
      handleCaseDropboxImport(
        fake.db,
        job({ caseId: CASE, userId: USER, fileId: "/path.pdf", visibility: "shared" }),
      ),
    ).rejects.toMatchObject({ message: "invalid_payload" });
  });

  it("stops at a disconnected Dropbox with a code the person can act on", async () => {
    mocks.dropboxAccessToken.mockRejectedValue(
      new DropboxError("dropbox.not_connected", "Connect Dropbox first."),
    );
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [] },
      { table: "documents", op: "delete" },
    ]);
    await expect(
      handleCaseDropboxImport(
        fake.db,
        job({ caseId: CASE, userId: USER, fileId: "id:a", visibility: "shared", filedOn: null }),
      ),
    ).rejects.toMatchObject({ message: "not_connected" });
    // The retry cleanup may only touch this person's own unfiled case file.
    expect(fake.calls[2].filters).toEqual(
      expect.arrayContaining([
        ["eq", "user_id", USER],
        ["eq", "library_kind", "case_file"],
      ]),
    );
  });
});

describe("re-importing an unchanged Dropbox file", () => {
  const job = (payload: Record<string, unknown>) =>
    ({ id: "job-2", kind: "case.dropbox_import", payload, attempts: 0, max_attempts: 4 }) as unknown as DbJob;
  const DBX_HASH = "d".repeat(64);

  it("answers from the kept Dropbox hash without downloading anything", async () => {
    mocks.dropboxAccessToken.mockResolvedValue("token");
    mocks.getDropboxMetadata.mockResolvedValue({
      kind: "file",
      id: "id:a",
      name: "Order.pdf",
      path: "/Case/Order.pdf",
      size: 1000,
      contentHash: DBX_HASH,
      modifiedAt: null,
    });
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row({ source: "dropbox", source_ref: "id:a" })] },
      { table: "documents", op: "delete" },
      { table: "nora_case_document_sources", data: [{ case_document_id: FILED }] },
    ]);
    await expect(
      handleCaseDropboxImport(fake.db, job({ caseId: CASE, userId: USER, fileId: "id:a", visibility: "shared", filedOn: null })),
    ).resolves.toEqual({ outcome: "duplicate", case_document_id: FILED, downloaded: false });
    fake.done();
    expect(fake.calls[3].filters).toEqual(
      expect.arrayContaining([
        ["eq", "case_id", CASE],
        ["eq", "side_id", SIDE],
        ["eq", "dropbox_content_hash", DBX_HASH],
      ]),
    );
    expect(mocks.downloadDropboxFile).not.toHaveBeenCalled();
  });

  it("downloads again when the kept copy was withdrawn", async () => {
    mocks.dropboxAccessToken.mockResolvedValue("token");
    mocks.getDropboxMetadata.mockResolvedValue({
      kind: "file", id: "id:a", name: "Order.pdf", path: "/Order.pdf", size: 1000, contentHash: DBX_HASH, modifiedAt: null,
    });
    mocks.downloadDropboxFile.mockRejectedValue(new DropboxError("dropbox.not_found", "gone"));
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row({ source: "dropbox", withdrawn_at: "2026-12-11T00:00:00Z" })] },
      { table: "documents", op: "delete" },
      { table: "nora_case_document_sources", data: [{ case_document_id: FILED }] },
    ]);
    await expect(
      handleCaseDropboxImport(fake.db, job({ caseId: CASE, userId: USER, fileId: "id:a", visibility: "shared", filedOn: null })),
    ).rejects.toMatchObject({ message: "dropbox_not_found" });
    expect(mocks.downloadDropboxFile).toHaveBeenCalledTimes(1);
  });
});

describe("listing imports", () => {
  it("shows the caller's own jobs for the case and never a raw error", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      {
        table: "db_jobs",
        data: [
          { id: "j1", payload: { fileId: "id:a" }, status: "failed", result: null, last_error: "too_large", created_at: "t", finished_at: "t" },
          { id: "j2", payload: { fileId: "id:b" }, status: "failed", result: null, last_error: "ECONNRESET at 10.0.0.1", created_at: "t", finished_at: "t" },
          { id: "j3", payload: { fileId: "id:c" }, status: "done", result: { outcome: "duplicate" }, last_error: null, created_at: "t", finished_at: "t" },
        ],
      },
    ]);
    const result = await listCaseImports(fake.db, { userId: USER, caseId: CASE });
    expect(fake.calls[1].filters).toEqual(
      expect.arrayContaining([
        ["eq", "payload->>caseId", CASE],
        ["eq", "payload->>userId", USER],
      ]),
    );
    expect(result.ok && result.data.imports.map((i) => [i.error, i.outcome])).toEqual([
      ["too_large", null],
      ["import_failed", null],
      [null, "duplicate"],
    ]);
  });
});
