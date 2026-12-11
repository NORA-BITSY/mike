// Made-up documents and Dropbox entries only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

const mocks = vi.hoisted(() => ({
  dropboxAccessToken: vi.fn(),
  getDropboxMetadata: vi.fn(),
  listDropboxFolder: vi.fn(),
}));
vi.mock("../../../lib/integrations/dropbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/integrations/dropbox")>()),
  dropboxAccessToken: mocks.dropboxAccessToken,
  getDropboxMetadata: mocks.getDropboxMetadata,
  listDropboxFolder: mocks.listDropboxFolder,
}));

import { DropboxError } from "../../../lib/integrations/dropbox";
import { pageSignatures, SIGNATURE_VERSION } from "../../../lib/ingest/nearDuplicates";
import { dryRunCaseDropboxImport, getCaseDuplicates } from "../cases.service";

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const SIDE = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const seat = { case_id: CASE, side_id: SIDE, status: "active", title: "In re Example" };
const doc = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  case_id: CASE,
  side_id: SIDE,
  source: "upload",
  source_ref: null,
  content_sha256: id.replace(/-/g, "").slice(0, 1).repeat(64),
  withdrawn_at: null,
  page_count: 2,
  storage_path: "s",
  pdf_storage_path: "s",
  ...over,
});
const words = (seed: number) =>
  Array.from({ length: 200 }, (_, i) => `w${(seed * 7919 + i * 104729) % 997}`).join(" ");

beforeEach(() => {
  mocks.dropboxAccessToken.mockReset().mockResolvedValue("token");
  mocks.getDropboxMetadata.mockReset();
  mocks.listDropboxFolder.mockReset();
});

describe("getCaseDuplicates", () => {
  it("checks the seat before reading anything", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(await getCaseDuplicates(fake.db, { userId: USER, caseId: CASE })).toMatchObject({ ok: false, kind: "not_found" });
    fake.done();
  });

  it("compares only live documents the reader may see, with signatures of the current method", async () => {
    const pages = pageSignatures([words(1), words(2)]);
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_case_documents_for", data: [doc(A), doc(B), doc(C, { withdrawn_at: "2026-12-11T00:00:00Z" })] },
      {
        rpc: "nora_case_document_signatures_for",
        data: [
          { case_document_id: A, content_sha256: "a", method: SIGNATURE_VERSION, page_count: 2, pages },
          { case_document_id: B, content_sha256: "b", method: SIGNATURE_VERSION, page_count: 2, pages },
          // A withdrawn document never comes back from the database; a stale
          // method is ignored rather than compared.
          { case_document_id: C, content_sha256: "c", method: "old-method", page_count: 2, pages },
        ],
      },
    ]);
    const out = await getCaseDuplicates(fake.db, { userId: USER, caseId: CASE });
    expect(fake.calls[2].args).toEqual({ p_case_id: CASE, p_user_id: USER });
    expect(out).toMatchObject({
      ok: true,
      data: {
        documents: 2,
        signed: 2,
        findings: [{ kind: "near_duplicate", documents: [A, B], similarity: 1 }],
      },
    });
  });
});

describe("dryRunCaseDropboxImport", () => {
  const H = (n: number) => n.toString(16).padStart(64, "0");
  const file = (id: string, name: string, hash: number) => ({
    kind: "file",
    id: `id:${id}`,
    name,
    path: `/Case/${name}`,
    size: 100,
    contentHash: H(hash),
    modifiedAt: null,
  });

  it("refuses a body with neither or both of file_ids and folder", async () => {
    for (const body of [{}, { file_ids: ["id:a"], folder: "" }, { folder: "relative/path" }, { file_ids: ["/x.pdf"] }]) {
      expect(await dryRunCaseDropboxImport(scriptedDb([]).db, { userId: USER, caseId: CASE, body })).toMatchObject({
        ok: false,
        kind: "validation",
      });
    }
  });

  it("lists a folder recursively and reports against this side's own imports only", async () => {
    mocks.listDropboxFolder
      .mockResolvedValueOnce({ entries: [file("x", "New.pdf", 1), { ...file("dir", "Sub", 0), kind: "folder" }], cursor: "c1", hasMore: true })
      .mockResolvedValueOnce({ entries: [file("y", "Old.pdf", 2)], cursor: "c2", hasMore: false });
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      {
        rpc: "nora_case_documents_for",
        data: [
          doc(A, { source: "dropbox", source_ref: "id:y" }),
          // Another side's shared import says nothing about this side's.
          doc(B, { side_id: OTHER, source: "dropbox", source_ref: "id:x" }),
        ],
      },
      { table: "nora_case_document_sources", data: [{ case_document_id: A, dropbox_content_hash: H(2) }] },
    ]);
    const out = await dryRunCaseDropboxImport(fake.db, { userId: USER, caseId: CASE, body: { folder: "/Case" } });
    fake.done();
    expect(mocks.listDropboxFolder).toHaveBeenNthCalledWith(1, "token", { path: "/Case", cursor: undefined, recursive: true });
    expect(mocks.listDropboxFolder).toHaveBeenNthCalledWith(2, "token", { path: "/Case", cursor: "c1", recursive: true });
    expect(out).toMatchObject({
      ok: true,
      data: {
        files: [
          { id: "id:x", verdict: "new" },
          { id: "id:y", verdict: "already_filed" },
        ],
        import_file_ids: ["id:x"],
        truncated: false,
      },
    });
  });

  it("reads chosen files by id and leaves out ones that are gone", async () => {
    mocks.getDropboxMetadata.mockImplementation(async (_t: string, id: string) => {
      if (id === "id:gone") throw new DropboxError("dropbox.not_found", "gone");
      return file(id.slice(3), "Motion.pdf", 9);
    });
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_case_documents_for", data: [] },
    ]);
    const out = await dryRunCaseDropboxImport(fake.db, {
      userId: USER,
      caseId: CASE,
      body: { file_ids: ["id:keep", "id:gone", "id:keep"] },
    });
    expect(mocks.getDropboxMetadata).toHaveBeenCalledTimes(2);
    expect(out).toMatchObject({ ok: true, data: { totals: { files: 1, would_import: 1 } } });
  });

  it("turns a disconnected Dropbox into a conflict the person can act on", async () => {
    mocks.dropboxAccessToken.mockRejectedValue(new DropboxError("dropbox.not_connected", "Connect Dropbox first."));
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [seat] }]);
    expect(await dryRunCaseDropboxImport(fake.db, { userId: USER, caseId: CASE, body: { folder: "" } })).toMatchObject({
      ok: false,
      kind: "conflict",
    });
  });
});
