import { beforeEach, describe, expect, it, vi } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

const mocks = vi.hoisted(() => ({
  downloadFile: vi.fn(),
  extractPdfText: vi.fn(),
  secondPassPages: vi.fn(),
  secondPassEnabled: { value: false },
}));
vi.mock("../../../lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/storage")>()),
  downloadFile: mocks.downloadFile,
}));
vi.mock("../../../lib/pdfText", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/pdfText")>()),
  extractPdfText: mocks.extractPdfText,
}));
vi.mock("../../../lib/ocrSecondPass", () => ({
  secondPassConfig: () => ({
    enabled: mocks.secondPassEnabled.value,
    python: "python3",
    script: "ocr_second_pass.py",
    pages: 2,
    timeoutMs: 1000,
  }),
  secondPassPages: mocks.secondPassPages,
}));

import { NonRetryableJobError } from "../../../lib/dbq/runner";
import type { DbJob } from "../../../lib/dbq/types";
import { OcrError } from "../../../lib/ocr";
import { handleCaseDocumentCheck } from "../cases.service";

// The job that records whether a filed document shows its case's number.
// What counts as the number is src/lib/caseNumber.test.ts; this covers which
// file is read, for whom, and when the second pass runs.

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const SIDE = "33333333-3333-4333-8333-333333333333";
const DOC = "55555555-5555-4555-8555-555555555555";
const FILED = "66666666-6666-4666-8666-666666666666";

const seat = (over: Record<string, unknown> = {}) => ({
  case_id: CASE,
  title: "In re A.B.",
  jurisdiction: "us-wi",
  case_number: "2099JC000451",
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
  file_type: "pdf",
  content_sha256: "a".repeat(64),
  withdrawn_at: null,
  storage_path: `documents/${USER}/${DOC}/scan.pdf`,
  pdf_storage_path: `converted-pdfs/${USER}/${DOC}.pdf`,
  ...over,
});

const job = (payload: Record<string, unknown> = {}): DbJob =>
  ({
    id: "99999999-9999-4999-8999-999999999999",
    kind: "case.document_check",
    payload: { caseId: CASE, userId: USER, caseDocumentId: FILED, ...payload },
  }) as unknown as DbJob;

beforeEach(() => {
  mocks.downloadFile.mockReset().mockResolvedValue(new ArrayBuffer(8));
  mocks.extractPdfText.mockReset();
  mocks.secondPassPages.mockReset();
  mocks.secondPassEnabled.value = false;
});

function readsThenRecords() {
  return scriptedDb([
    { rpc: "nora_case_memberships", data: [seat()] },
    { rpc: "nora_case_documents_for", data: [row()] },
    { table: "nora_case_document_checks", data: null },
    { table: "nora_case_document_checks", op: "upsert" },
  ]);
}

describe("the case-number check job", () => {
  it("reads the searchable copy and records a match from the text layer", async () => {
    mocks.secondPassEnabled.value = true;
    mocks.extractPdfText.mockResolvedValue("Case No. 2099JC000451");
    const fake = readsThenRecords();
    await expect(handleCaseDocumentCheck(fake.db, job())).resolves.toMatchObject({
      outcome: "checked",
      status: "matched",
      engine: "text_layer",
    });
    expect(mocks.downloadFile).toHaveBeenCalledWith(`converted-pdfs/${USER}/${DOC}.pdf`);
    // A match needs no second reading.
    expect(mocks.secondPassPages).not.toHaveBeenCalled();
    expect(fake.calls[3].payload).toMatchObject({
      case_document_id: FILED,
      case_number_status: "matched",
      case_number_found: null,
      engine: "text_layer",
    });
    fake.done();
  });

  it("records a look-alike misreading with what was read, when there is no second pass", async () => {
    mocks.extractPdfText.mockResolvedValue("Case No. 20993C000451");
    const fake = readsThenRecords();
    await handleCaseDocumentCheck(fake.db, job());
    expect(fake.calls[3].payload).toMatchObject({
      case_number_status: "corrected",
      case_number_found: "20993C000451",
      engine: "text_layer",
    });
  });

  it("keeps the second pass's reading when it finds the number as printed", async () => {
    mocks.secondPassEnabled.value = true;
    mocks.extractPdfText.mockResolvedValue("Case No. 20993C000451");
    mocks.secondPassPages.mockResolvedValue([{ text: "Case No. 2099JC000451", confidence: 0.98 }]);
    const fake = readsThenRecords();
    await handleCaseDocumentCheck(fake.db, job());
    expect(mocks.secondPassPages).toHaveBeenCalledTimes(1);
    expect(fake.calls[3].payload).toMatchObject({
      case_number_status: "matched",
      engine: "paddleocr",
    });
  });

  it("keeps the text layer's answer when the second pass does no better or fails", async () => {
    mocks.secondPassEnabled.value = true;
    mocks.extractPdfText.mockResolvedValue("Case No. 20993C000451");
    mocks.secondPassPages.mockResolvedValueOnce([{ text: "Notice", confidence: 0.9 }]);
    let fake = readsThenRecords();
    await handleCaseDocumentCheck(fake.db, job());
    expect(fake.calls[3].payload).toMatchObject({ case_number_status: "corrected", engine: "text_layer" });

    mocks.secondPassPages.mockRejectedValueOnce(new OcrError("ocr.timeout", "slow"));
    fake = readsThenRecords();
    await handleCaseDocumentCheck(fake.db, job());
    expect(fake.calls[3].payload).toMatchObject({ case_number_status: "corrected", engine: "text_layer" });
  });

  it("reads the file as filed when there is no searchable copy", async () => {
    mocks.extractPdfText.mockResolvedValue("Case No. 2099JC000451");
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row({ pdf_storage_path: null })] },
      { table: "nora_case_document_checks", data: null },
      { table: "nora_case_document_checks", op: "upsert" },
    ]);
    await handleCaseDocumentCheck(fake.db, job());
    expect(mocks.downloadFile).toHaveBeenCalledWith(`documents/${USER}/${DOC}/scan.pdf`);
  });

  it("does no work when the file, number and settings are unchanged since the last check", async () => {
    mocks.extractPdfText.mockResolvedValue("Case No. 2024JC000051");
    const first = readsThenRecords();
    await handleCaseDocumentCheck(first.db, job());
    const hash = (first.calls[3].payload as { input_hash: string }).input_hash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    mocks.downloadFile.mockClear();

    const again = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row()] },
      { table: "nora_case_document_checks", data: { input_hash: hash } },
    ]);
    await expect(handleCaseDocumentCheck(again.db, job())).resolves.toEqual({ outcome: "unchanged" });
    again.done();
    expect(mocks.downloadFile).not.toHaveBeenCalled();

    // Turning the second pass on is a changed input: the check runs again.
    mocks.secondPassEnabled.value = true;
    const changed = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [row()] },
      { table: "nora_case_document_checks", data: { input_hash: hash } },
      { table: "nora_case_document_checks", op: "upsert" },
    ]);
    await expect(handleCaseDocumentCheck(changed.db, job())).resolves.toMatchObject({ outcome: "checked" });
    expect((changed.calls[3].payload as { input_hash: string }).input_hash).not.toBe(hash);
  });

  it("skips a case without a number before reading any file", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [seat({ case_number: null })] }]);
    await expect(handleCaseDocumentCheck(fake.db, job())).resolves.toEqual({
      outcome: "skipped",
      reason: "no_case_number",
    });
    expect(mocks.downloadFile).not.toHaveBeenCalled();
    fake.done();
  });

  it("checks nothing for a filer who has left the case or a filing they cannot see", async () => {
    let fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    await expect(handleCaseDocumentCheck(fake.db, job())).resolves.toMatchObject({ outcome: "skipped" });
    fake.done();

    fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_case_documents_for", data: [] },
    ]);
    await expect(handleCaseDocumentCheck(fake.db, job())).resolves.toMatchObject({ outcome: "skipped" });
    fake.done();
    expect(mocks.downloadFile).not.toHaveBeenCalled();
  });

  it("refuses a malformed payload without retrying", async () => {
    const fake = scriptedDb([]);
    await expect(
      handleCaseDocumentCheck(fake.db, job({ caseDocumentId: "../etc" })),
    ).rejects.toBeInstanceOf(NonRetryableJobError);
  });
});
