import { beforeEach, describe, expect, it, vi } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

const mocks = vi.hoisted(() => ({ recordAudit: vi.fn() }));
vi.mock("../../../lib/audit", () => ({ recordAudit: mocks.recordAudit }));
import {
  classifyCaseDocument,
  getCaseManifest,
  recordCaseFact,
  recordCaseRequest,
  resolveCaseFlag,
} from "../cases.service";
import { factValueOf } from "../cases.manifest";

// The database rules are proved by src/__tests__/sql/nora-case-manifest.isolation.sql,
// derivation by cases.flags.test.ts, and the whole path through PostgREST by
// src/__tests__/integration/cases.manifest.supabase.test.ts. These cover what
// the service adds: validation against the pack before any query, the
// membership gate, the "no pack" answer, refusal mapping, and audit rows
// that carry no text.

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const SIDE = "33333333-3333-4333-8333-333333333333";
const DOC = "99999999-9999-4999-8999-999999999999";
const ENTRY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const seat = (jurisdiction = "us-wi") => ({
  case_id: CASE,
  title: "In re A.B.",
  jurisdiction,
  case_number: null,
  status: "active",
  created_at: "2026-12-10T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
  member_id: "m1",
  side_id: SIDE,
  side_kind: "parent",
  side_label: "Father",
  role: "party",
  is_admin: true,
});
const gate = (jurisdiction?: string) => ({ rpc: "nora_case_memberships", data: [seat(jurisdiction)] });
const audited = () => mocks.recordAudit.mock.calls.map((call) => call[1] as { action: string; detail: Record<string, unknown> });

beforeEach(() => mocks.recordAudit.mockReset());

describe("recordCaseFact", () => {
  it("refuses a malformed fact before any query", async () => {
    const fake = scriptedDb([]);
    for (const body of [
      null,
      { visibility: "public", fact: "removedOn", value: "2024-03-01" },
      { visibility: "shared", fact: "bad name", value: 1 },
      { visibility: "shared", fact: "kind", value: "x", collection: "placementChanges" },
      { visibility: "shared", fact: "kind", value: "x", collection: "placementChanges", item_key: "has space" },
    ]) {
      expect((await recordCaseFact(fake.db, { userId: USER, caseId: CASE, body })).ok).toBe(false);
    }
    fake.done();
  });

  it("checks the fact and its value against the case's pack", async () => {
    let fake = scriptedDb([gate()]);
    expect(await recordCaseFact(fake.db, { userId: USER, caseId: CASE, body: { visibility: "shared", fact: "notAFact", value: true } })).toMatchObject({
      ok: false,
      kind: "validation",
    });
    fake = scriptedDb([gate()]);
    expect(await recordCaseFact(fake.db, { userId: USER, caseId: CASE, body: { visibility: "shared", fact: "removedOn", value: true } })).toMatchObject({
      ok: false,
      kind: "validation",
    });
    fake = scriptedDb([gate("us-mn")]);
    expect(await recordCaseFact(fake.db, { userId: USER, caseId: CASE, body: { visibility: "shared", fact: "removedOn", value: "2024-03-01" } })).toMatchObject({
      ok: false,
      kind: "conflict",
    });
  });

  it("writes the fact through nora_add_case_statement and audits names, not values", async () => {
    const fake = scriptedDb([gate(), { rpc: "nora_add_case_statement", data: ENTRY }]);
    const result = await recordCaseFact(fake.db, {
      userId: USER,
      caseId: CASE,
      body: { visibility: "shared", fact: "kind", collection: "placementChanges", item_key: "pc-1", value: "out_to_out", detail: "Moved to the aunt's" },
    });
    expect(result).toEqual({ ok: true, data: { entry_id: ENTRY } });
    expect(fake.calls[1].args).toMatchObject({
      p_kind: "case_fact",
      p_visibility: "shared",
      p_body: { fact: "kind", collection: "placementChanges", item_key: "pc-1", value: "out_to_out", pack_id: "us-wi-chips" },
    });
    expect(audited()).toEqual([
      expect.objectContaining({ action: "case.fact.recorded", detail: expect.objectContaining({ fact: "kind", entry_id: ENTRY }) }),
    ]);
    expect(JSON.stringify(audited())).not.toMatch(/aunt|out_to_out/);
  });

  it("maps a refused correction onto a sentence", async () => {
    const fake = scriptedDb([gate(), { rpc: "nora_add_case_statement", error: { code: "23514" } }]);
    expect(
      await recordCaseFact(fake.db, { userId: USER, caseId: CASE, body: { visibility: "shared", fact: "petitionFiled", value: true, supersedes_id: ENTRY } }),
    ).toMatchObject({ ok: false, kind: "validation" });
  });
});

describe("factValueOf", () => {
  it("accepts each type only in its own shape", () => {
    expect(factValueOf({ id: "a", type: "dates" }, ["2024-02-01", "2024-01-01", "2024-01-01"])).toEqual({ ok: true, value: ["2024-01-01", "2024-02-01"] });
    expect(factValueOf({ id: "a", type: "date" }, "2024-02-30").ok).toBe(false);
    expect(factValueOf({ id: "a", type: "number" }, -1).ok).toBe(false);
    expect(factValueOf({ id: "a", type: "enum", values: ["x"] }, "y").ok).toBe(false);
    expect(factValueOf({ id: "a", type: "text" }, "  Provider  ")).toEqual({ ok: true, value: "Provider" });
  });
});

describe("classifyCaseDocument", () => {
  it("knows which types are filed per item", async () => {
    let fake = scriptedDb([gate()]);
    expect(
      await classifyCaseDocument(fake.db, { userId: USER, caseId: CASE, caseDocumentId: DOC, body: { visibility: "shared", document_type_id: "service_referral" } }),
    ).toMatchObject({ ok: false, kind: "validation" });
    fake = scriptedDb([gate()]);
    expect(
      await classifyCaseDocument(fake.db, { userId: USER, caseId: CASE, caseDocumentId: DOC, body: { visibility: "shared", document_type_id: "chips_petition", instance_key: "x" } }),
    ).toMatchObject({ ok: false, kind: "validation" });
  });

  it("answers not found for a document the caller cannot see", async () => {
    const fake = scriptedDb([gate(), { rpc: "nora_classify_case_document", error: { code: "42501" } }]);
    expect(
      await classifyCaseDocument(fake.db, { userId: USER, caseId: CASE, caseDocumentId: DOC, body: { visibility: "shared", document_type_id: "chips_petition" } }),
    ).toMatchObject({ ok: false, kind: "not_found" });
  });
});

describe("resolveCaseFlag and recordCaseRequest", () => {
  it("needs a reason and a flag type the pack knows", async () => {
    let fake = scriptedDb([]);
    expect(
      await resolveCaseFlag(fake.db, { userId: USER, caseId: CASE, body: { visibility: "shared", flag_key: "missing:document:x", state: "resolved", reason: " " } }),
    ).toMatchObject({ ok: false, kind: "validation" });
    fake = scriptedDb([gate()]);
    expect(
      await resolveCaseFlag(fake.db, { userId: USER, caseId: CASE, body: { visibility: "shared", flag_key: "bogus:document:x", state: "resolved", reason: "Done" } }),
    ).toMatchObject({ ok: false, kind: "validation" });
  });

  it("refuses a request addressed to the caller's own side", async () => {
    const fake = scriptedDb([gate(), { table: "nora_case_sides", data: { id: SIDE } }]);
    expect(
      await recordCaseRequest(fake.db, { userId: USER, caseId: CASE, body: { visibility: "shared", title: "Records", to_side_id: SIDE } }),
    ).toMatchObject({ ok: false, kind: "validation" });
  });
});

describe("getCaseManifest", () => {
  it("refuses a bad as_of before any query, and hides a case the caller is not on", async () => {
    let fake = scriptedDb([]);
    expect(await getCaseManifest(fake.db, { userId: USER, caseId: CASE, asOf: "yesterday" })).toMatchObject({ ok: false, kind: "validation" });
    fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(await getCaseManifest(fake.db, { userId: USER, caseId: CASE })).toMatchObject({ ok: false, kind: "not_found" });
  });
});
