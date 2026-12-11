import { afterEach, describe, expect, it, vi } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

import type { DbJob } from "../../../lib/dbq/types";
import { verifyCaseExportJsonl } from "../../../lib/enrichment/export";
import { RULES_VERSION } from "../../../lib/enrichment/rules";
import { enrichmentInputHash } from "../cases.enrichment";
import { exportCaseCollection, getCaseEnrichment, handleCaseEnrich } from "../cases.service";

// Who may see which finding, and what an export may hold, is decided in the
// database (src/__tests__/sql/nora-case-enrichment.isolation.sql). These
// tests cover what the service adds: the seat is checked first, only
// verified findings are sent, the model pass stays off by default, and the
// export asks only for shared rows and comes out sealed.

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const FILED = "66666666-6666-4666-8666-666666666666";
const SHA = "a".repeat(64);
const PASSAGES = "b".repeat(64);
const seat = { case_id: CASE, side_id: "s", status: "active", title: "In re A.B.", case_number: "2099JC000123" };
const job = (payload: Record<string, unknown>) =>
  ({ id: "j", kind: "case.enrich", payload, attempts: 0, max_attempts: 3 }) as unknown as DbJob;
const BODY = "Case 2099JC000123. Hearing on March 3, 2099 before Judge Alma Pierce under § 260C.301.";

afterEach(() => vi.unstubAllEnvs());

describe("handleCaseEnrich", () => {
  it("rejects a malformed payload without retrying", async () => {
    await expect(handleCaseEnrich(scriptedDb([]).db, job({ caseDocumentId: "x" }))).rejects.toThrow("invalid_payload");
  });

  it("stores rule findings with their passage and quote, and no model pass by default", async () => {
    vi.stubEnv("NORA_ENRICHMENT_MODEL", "on"); // on, but managed models are off: still no model pass
    const fake = scriptedDb([
      { table: "nora_case_documents", data: { id: FILED, case_id: CASE, content_sha256: SHA, withdrawn_at: null } },
      { table: "nora_case_document_enrichment_index", data: [] },
      { table: "nora_case_document_search_index", data: { input_hash: PASSAGES } },
      { table: "nora_case_document_passages", data: [{ id: 41, page_start: 1, passage_index: 0, body: BODY }] },
      { table: "nora_cases", data: { jurisdiction: "us-mn" } },
      { rpc: "nora_replace_case_document_enrichment", data: 4 },
      { table: "nora_case_document_enrichment_index", op: "update" },
    ]);
    const out = await handleCaseEnrich(fake.db, job({ caseId: CASE, caseDocumentId: FILED }));
    expect(out).toEqual({ outcome: "enriched", passages: 1, rules_kept: 4, rules_refused: 0 });
    expect(fake.calls[4].filters).toEqual([["eq", "id", CASE]]);
    expect(fake.calls[6].payload).toEqual({ input_hash: enrichmentInputHash("rules", SHA, PASSAGES, RULES_VERSION) });
    fake.done();
    const args = fake.calls[5].args as { p_source: string; p_version: string; p_items: Array<Record<string, unknown>> };
    expect(args.p_source).toBe("rules");
    expect(args.p_version).toBe(RULES_VERSION);
    for (const item of args.p_items) {
      expect(item.passage_id).toBe(41);
      expect(BODY.slice(item.quote_start as number, (item.quote_start as number) + (item.quote as string).length)).toBe(item.quote);
    }
    expect(args.p_items.map((i) => i.kind).sort()).toEqual(["case_number", "date", "person", "statute"]);
    // The case's state reads the bare section.
    expect(args.p_items.find((i) => i.kind === "statute")).toMatchObject({
      value: "Minn. Stat. § 260C.301",
      detail: { jurisdiction: "us-mn", assumed: "case_jurisdiction" },
    });
  });

  it("skips a document already enriched from the same bytes with the same rules", async () => {
    const fake = scriptedDb([
      { table: "nora_case_documents", data: { id: FILED, content_sha256: SHA, withdrawn_at: null } },
      {
        table: "nora_case_document_enrichment_index",
        data: [{ source: "rules", input_hash: enrichmentInputHash("rules", SHA, PASSAGES, RULES_VERSION) }],
      },
      { table: "nora_case_document_search_index", data: { input_hash: PASSAGES } },
    ]);
    expect(await handleCaseEnrich(fake.db, job({ caseId: CASE, caseDocumentId: FILED }))).toEqual({ outcome: "unchanged" });
  });

  it("enriches again when the passages were rebuilt from other inputs", async () => {
    const fake = scriptedDb([
      { table: "nora_case_documents", data: { id: FILED, content_sha256: SHA, withdrawn_at: null } },
      {
        table: "nora_case_document_enrichment_index",
        data: [{ source: "rules", input_hash: enrichmentInputHash("rules", SHA, PASSAGES, RULES_VERSION) }],
      },
      { table: "nora_case_document_search_index", data: { input_hash: "c".repeat(64) } },
      { table: "nora_case_document_passages", data: [] },
      { table: "nora_cases", data: { jurisdiction: "us-wi" } },
      { rpc: "nora_replace_case_document_enrichment", data: 0 },
      { table: "nora_case_document_enrichment_index", op: "update" },
    ]);
    expect(await handleCaseEnrich(fake.db, job({ caseId: CASE, caseDocumentId: FILED }))).toMatchObject({ outcome: "enriched" });
    fake.done();
  });
});

describe("getCaseEnrichment", () => {
  it("checks the seat first and validates filters", async () => {
    expect(await getCaseEnrichment(scriptedDb([{ rpc: "nora_case_memberships", data: [] }]).db, { userId: USER, caseId: CASE })).toMatchObject({
      ok: false,
    });
    expect(
      await getCaseEnrichment(scriptedDb([{ rpc: "nora_case_memberships", data: [seat] }]).db, { userId: USER, caseId: CASE, kind: "mood" }),
    ).toMatchObject({ ok: false });
  });

  it("asks the database for what this reader may see, private included", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_case_enrichment_for", data: [] },
    ]);
    await getCaseEnrichment(fake.db, { userId: USER, caseId: CASE });
    expect(fake.calls[1].args).toEqual({ p_case_id: CASE, p_user_id: USER, p_shared_only: false });
  });
});

describe("exportCaseCollection", () => {
  it("reads shared rows only and returns a sealed file", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_case_export_documents", data: [{ id: FILED, title: "Order", filed_on: null, side_id: "s", visibility: "shared", content_sha256: SHA }] },
      { rpc: "nora_case_export_passages", data: [{ id: 41, case_document_id: FILED, page_start: 1, page_end: 1, passage_index: 0, body: BODY }] },
      {
        rpc: "nora_case_enrichment_for",
        data: [{ id: 1, case_document_id: FILED, passage_id: 41, page: 1, kind: "case_number", value: "2099JC000123", detail: {}, quote: "2099JC000123", quote_start: 5, source: "rules", method: "rules:case_number", model: null }],
      },
      { table: "audit_events", op: "insert" },
    ]);
    const out = await exportCaseCollection(fake.db, { userId: USER, caseId: CASE, now: new Date("2099-01-02T00:00:00Z") });
    expect(fake.calls[1].args).toEqual({ p_case_id: CASE, p_user_id: USER, p_include_own_private: false });
    expect(fake.calls[3].args).toEqual({ p_case_id: CASE, p_user_id: USER, p_shared_only: true });
    expect(out).toMatchObject({ ok: true, data: { filename: "case-2099JC000123-2099-01-02.jsonl" } });
    if (!out.ok) return;
    expect(verifyCaseExportJsonl(out.data.body)).toMatchObject({ ok: true });
  });

  it("adds the caller's own private documents only when asked, and says so in the file", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat] },
      { rpc: "nora_case_export_documents", data: [{ id: FILED, title: "Notes", filed_on: null, side_id: "s", visibility: "side", content_sha256: SHA }] },
      { rpc: "nora_case_export_passages", data: [] },
      { rpc: "nora_case_enrichment_for", data: [] },
      { table: "audit_events", op: "insert" },
    ]);
    const out = await exportCaseCollection(fake.db, { userId: USER, caseId: CASE, includeOwnPrivate: "true" });
    expect(fake.calls[1].args).toMatchObject({ p_include_own_private: true });
    expect(fake.calls[3].args).toMatchObject({ p_shared_only: false });
    expect(out.ok && out.data.filename.endsWith("-with-private.jsonl")).toBe(true);
    if (out.ok) expect(JSON.parse(out.data.body.split("\n")[0]).private_material).toMatchObject({ included: true, side_id: "s" });
  });

  it("refuses an unreadable opt-in value", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [seat] }]);
    expect(await exportCaseCollection(fake.db, { userId: USER, caseId: CASE, includeOwnPrivate: "maybe" })).toMatchObject({ ok: false });
  });
});
